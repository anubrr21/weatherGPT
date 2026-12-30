import logging
import re
from datetime import timedelta, timezone
from typing import Any

import httpx
from sqlalchemy import func, select

from app.config import get_settings
from app.db import Feedback, Session, settled, utcnow
from app.services.http import client
from app.services.sky_reports import Meter

log = logging.getLogger("weathergpt.feedback")

TAGS = ("Easy to use", "Good information", "Looks great", "The chat assistant", "Something is wrong", "Something is missing", "Too slow", "Hard to understand")
ADDRESS = re.compile(r"[^@\s<>\"',;:]+@[^@\s<>\"',;:]+\.[^@\s<>\"',;:]{2,}")
MAIL_URL = "https://api.brevo.com/v3/smtp/email"
MAILS_PER_DAY = 100
IST = timezone(timedelta(hours=5, minutes=30))

by_client = Meter(6)
by_address = Meter(60)


class TooMany(Exception):
    pass


def mail_ready() -> bool:
    s = get_settings()
    return bool(s.brevo_api_key.strip() and s.mail_from_email.strip())


def compose(row: Feedback) -> dict[str, str]:
    text = row.text or "No words, only a rating."
    when = row.created_at if row.created_at.tzinfo else row.created_at.replace(tzinfo=timezone.utc)
    lines = [
        "Hello,",
        f"Someone gave WeatherGPT {row.stars} out of 5.",
        text,
    ]
    if row.tags:
        lines.append("They also picked: " + ", ".join(row.tags) + ".")
    lines.append(
        f"It was written on the {row.page or 'weather'} screen, on a {row.device.lower()}, "
        f"with the app language set to {row.language}, on {when.astimezone(IST).strftime('%d %B %Y at %I:%M %p')}."
    )
    lines.append("They left an address, so you can simply reply to this message." if row.email else "They did not leave an address to reply to.")
    return {"subject": f"WeatherGPT feedback, {row.stars} out of 5", "text": "\n\n".join(lines)}


async def post_mail(row: Feedback) -> None:
    s = get_settings()
    mail = compose(row)
    body: dict[str, Any] = {
        "sender": {"name": s.mail_from_name, "email": s.mail_from_email.strip()},
        "to": [{"email": (s.feedback_to or s.mail_from_email).strip()}],
        "subject": mail["subject"],
        "textContent": mail["text"],
    }
    if row.email:
        body["replyTo"] = {"email": row.email}
    response = await client().post(MAIL_URL, json=body, headers={"api-key": s.brevo_api_key.strip(), "accept": "application/json"})
    if response.status_code >= 400:
        raise httpx.HTTPError(f"mail service answered {response.status_code}")


async def save(client_id: str, address: str, stars: int, text: str, tags: list[str], email: str, page: str, language: str, phone: bool) -> int:
    if not by_client.allow(client_id) or not by_address.allow(address):
        raise TooMany("Thank you! That is a lot of feedback for one hour. Please try again later.")

    async def store() -> int:
        async with Session() as s:
            row = Feedback(
                stars=stars,
                text=text.strip() or None,
                tags=[t for t in TAGS if t in tags],
                email=email.strip() or None,
                page=page.strip() or None,
                language=language,
                device="Phone" if phone else "Computer",
                created_at=utcnow(),
            )
            s.add(row)
            await s.commit()
            return row.id

    return await settled(store)


async def deliver(feedback_id: int) -> bool:
    if not mail_ready():
        return False
    async with Session() as s:
        row = await s.get(Feedback, feedback_id)
        if row is None or row.sent_at is not None:
            return False
        today = await s.scalar(select(func.count()).select_from(Feedback).where(Feedback.sent_at > utcnow() - timedelta(hours=24)))
        if (today or 0) >= MAILS_PER_DAY:
            return False
        await post_mail(row)
        row.sent_at = utcnow()
        row.email = None
        await s.commit()
    return True


async def deliver_quietly(feedback_id: int) -> None:
    try:
        await deliver(feedback_id)
    except Exception as exc:
        log.warning("feedback %s was not emailed, it will be tried again: %s", feedback_id, exc)


async def resend() -> tuple[int, int, str | None]:
    if not mail_ready():
        return 0, 0, "email is not set up"
    async with Session() as s:
        waiting = list((await s.scalars(select(Feedback.id).where(Feedback.sent_at.is_(None), Feedback.created_at < utcnow() - timedelta(minutes=2)).order_by(Feedback.id).limit(20))).all())
    done = 0
    for feedback_id in waiting:
        done += await deliver(feedback_id)
    return len(waiting), done, None
