import asyncio
from datetime import datetime, timedelta, timezone

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app import routes_feedback
from app.db import Base, Feedback
from app.services import feedback

ME = "client-aaaa"


class Settings:
    brevo_api_key = "test"
    mail_from_email = "owner@example.com"
    mail_from_name = "WeatherGPT"
    feedback_to = ""


@pytest.fixture
def box(monkeypatch, tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{(tmp_path / 'f.db').as_posix()}", poolclass=NullPool)
    session = async_sessionmaker(engine, expire_on_commit=False)
    clock = {"now": datetime.now(timezone.utc).replace(tzinfo=None)}
    monkeypatch.setattr(feedback, "Session", session)
    monkeypatch.setattr(feedback, "by_client", feedback.Meter(6))
    monkeypatch.setattr(feedback, "by_address", feedback.Meter(60))
    monkeypatch.setattr(feedback, "utcnow", lambda: clock["now"])
    monkeypatch.setattr(feedback, "get_settings", lambda: Settings)

    class Reply:
        status_code = 201

    class Mail:
        def __init__(self):
            self.sent = []
            self.down = False

        async def post(self, url, json, headers):
            if self.down:
                raise OSError("no network")
            self.sent.append(json)
            return Reply()

    mail = Mail()
    monkeypatch.setattr(feedback, "client", lambda: mail)

    async def create():
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)

    asyncio.run(create())

    async def rows():
        async with session() as s:
            return list((await s.scalars(select(Feedback))).all())

    app = FastAPI()
    app.include_router(routes_feedback.router)
    mail.web = TestClient(app)
    mail.rows = lambda: asyncio.run(rows())
    mail.clock = clock
    return mail


def give(box, **more):
    return box.web.post("/api/feedback", json={"client_id": ME, "stars": 4, **more})


def test_feedback_is_saved_and_emailed(box):
    assert give(box, text="बहुत अच्छा <b>app</b>", tags=["Too slow", "made up"], email="a@b.in", page="maps", language="hi").json() == {"saved": True}
    [mail] = box.sent
    assert mail["to"] == [{"email": "owner@example.com"}] and mail["replyTo"] == {"email": "a@b.in"}
    assert mail["subject"] == "WeatherGPT feedback, 4 out of 5" and "htmlContent" not in mail
    assert "बहुत अच्छा <b>app</b>" in mail["textContent"] and "made up" not in mail["textContent"]
    [row] = box.rows()
    assert row.sent_at is not None and row.email is None and row.tags == ["Too slow"]


def test_a_failed_email_goes_out_later_and_only_once(box):
    box.down = True
    assert give(box, text="hello", email="a@b.in").status_code == 200
    assert box.sent == [] and box.rows()[0].sent_at is None
    box.down = False
    box.clock["now"] += timedelta(minutes=5)
    assert asyncio.run(feedback.resend())[:2] == (1, 1)
    assert asyncio.run(feedback.resend())[:2] == (0, 0)
    assert len(box.sent) == 1 and box.sent[0]["replyTo"] == {"email": "a@b.in"}


def test_bad_values_are_refused(box):
    assert give(box, stars=0).status_code == 422
    assert give(box, stars=6).status_code == 422
    assert give(box, email="not an address").status_code == 422
    assert give(box, text="x" * 2001).status_code == 422
    assert box.sent == []


def test_one_person_cannot_flood_the_inbox(box):
    assert [give(box).status_code for _ in range(7)] == [200] * 6 + [429]


def test_the_daily_email_limit_keeps_the_rest_for_later(box, monkeypatch):
    monkeypatch.setattr(feedback, "MAILS_PER_DAY", 2)
    for _ in range(3):
        give(box)
    assert len(box.sent) == 2 and len(box.rows()) == 3
    box.clock["now"] += timedelta(hours=25)
    asyncio.run(feedback.resend())
    assert len(box.sent) == 3
