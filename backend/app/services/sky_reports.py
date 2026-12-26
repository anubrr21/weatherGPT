import asyncio
import logging
import math
import time
from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import delete, func, select

from app.db import Session, SkyReport, SkyVote, settled, utcnow
from app.services import weather
from app.services.fanout import fanout

log = logging.getLogger("weathergpt.sky_reports")

LIFE_MIN = {"drizzle": 45, "rain": 60, "heavy": 75, "thunder": 45, "hail": 45, "flood": 240, "fog": 90, "wind": 60, "clear": 45}
WET = {"drizzle", "rain", "heavy", "thunder", "hail"}
FAMILY = {**{k: "wet" for k in WET}, "flood": "flood", "fog": "fog", "wind": "wind", "clear": "clear"}
INDIA = (5.5, 38.0, 67.0, 98.5)
SAME_SPOT_KM = 4
NEARBY_KM = 12
VOTE_KM = 40
PER_CLIENT_HOUR = 6
PER_ADDRESS_HOUR = 30
VOTES_PER_HOUR = 40
SHOWN = 400


class Refused(Exception):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code


class Meter:
    def __init__(self, limit: int, window_s: float = 3600):
        self.limit = limit
        self.window_s = window_s
        self._hits: dict[str, deque[float]] = defaultdict(deque)

    def allow(self, key: str) -> bool:
        now = time.monotonic()
        if len(self._hits) > 5000:
            for old in [k for k, hits in self._hits.items() if not hits or hits[-1] < now - self.window_s]:
                self._hits.pop(old, None)
        hits = self._hits[key]
        while hits and hits[0] < now - self.window_s:
            hits.popleft()
        if len(hits) >= self.limit:
            return False
        hits.append(now)
        return True


by_client = Meter(PER_CLIENT_HOUR)
by_address = Meter(PER_ADDRESS_HOUR)
votes_by_client = Meter(VOTES_PER_HOUR)


def km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    a = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    return 6371 * 2 * math.asin(math.sqrt(a))


def in_india(lat: float, lon: float) -> bool:
    south, north, west, east = INDIA
    return south <= lat <= north and west <= lon <= east


def agrees_with(kind: str, now: dict[str, Any]) -> bool | None:
    cloud = now.get("cloud_cover")
    rain = now.get("precipitation")
    wind = now.get("wind_gusts_10m") or now.get("wind_speed_10m")
    humid = now.get("relative_humidity_2m")
    if kind in WET:
        if rain:
            return True
        return None if cloud is None or cloud >= 35 else False
    if kind == "clear":
        return None if rain is None else rain < 0.3
    if kind == "wind":
        return None if wind is None else wind >= 28
    if kind == "fog":
        return None if humid is None else humid >= 82
    return None


async def check(kind: str, lat: float, lon: float) -> bool | None:
    try:
        fc = await asyncio.wait_for(weather.forecast(lat, lon), 6)
        return agrees_with(kind, fc.get("current") or {})
    except Exception as exc:
        log.info("could not compare a report with the forecast: %s", type(exc).__name__)
        return None


def standing(report: SkyReport, yes: int, no: int, others: int) -> str:
    backing = yes + others
    if no >= 2 and no > backing:
        return "doubted"
    if backing >= 2 or (backing >= 1 and report.plausible is not False):
        return "confirmed"
    if report.plausible:
        return "likely"
    return "doubtful" if report.plausible is False else "new"


def _aware(value: datetime) -> datetime:
    return value if value.tzinfo else value.replace(tzinfo=timezone.utc)


async def active(client_id: str | None = None) -> list[dict[str, Any]]:
    async with Session() as s:
        rows = list((await s.scalars(select(SkyReport).where(SkyReport.expires_at > utcnow()).order_by(SkyReport.created_at.desc()).limit(SHOWN))).all())
        votes = (await s.execute(select(SkyVote.report_id, SkyVote.agrees, func.count()).where(SkyVote.report_id.in_([r.id for r in rows] or [0])).group_by(SkyVote.report_id, SkyVote.agrees))).all()
        mine = {}
        if client_id:
            mine = dict((await s.execute(select(SkyVote.report_id, SkyVote.agrees).where(SkyVote.client_id == client_id, SkyVote.report_id.in_([r.id for r in rows] or [0])))).all())
    tally = {(report_id, agrees): count for report_id, agrees, count in votes}
    out = []
    for r in rows:
        yes, no = tally.get((r.id, True), 0), tally.get((r.id, False), 0)
        others = len({o.client_id for o in rows if o.client_id != r.client_id and FAMILY[o.kind] == FAMILY[r.kind] and km(r.lat, r.lon, o.lat, o.lon) <= NEARBY_KM})
        state = standing(r, yes, no, others)
        own = client_id is not None and r.client_id == client_id
        if state == "doubted" and not own:
            continue
        out.append({
            "id": r.id, "kind": r.kind, "lat": r.lat, "lon": r.lon, "place": r.place, "at": _aware(r.created_at).isoformat(), "until": _aware(r.expires_at).isoformat(),
            "yes": yes, "no": no, "standing": state, "mine": own, "voted": mine.get(r.id),
        })
    return out


async def announce() -> None:
    try:
        await fanout.announce({"type": "sky"})
    except Exception as exc:
        log.info("could not announce a report: %s", exc)


async def add(client_id: str, address: str, kind: str, lat: float, lon: float, place: str | None) -> dict[str, Any]:
    if kind not in LIFE_MIN:
        raise Refused("kind", "Unknown kind of report")
    if not in_india(lat, lon):
        raise Refused("area", "Reports can only be made from India")
    if not by_client.allow(client_id) or not by_address.allow(address):
        raise Refused("limit", "You have sent several reports already. Please try again in a while")
    lat, lon = round(lat, 2), round(lon, 2)
    plausible = await check(kind, lat, lon)
    now = utcnow()

    async def store() -> int:
        async with Session() as s:
            old = (await s.scalars(select(SkyReport).where(SkyReport.client_id == client_id, SkyReport.expires_at > now))).all()
            gone = [r.id for r in old if km(r.lat, r.lon, lat, lon) <= SAME_SPOT_KM]
            stale = list((await s.scalars(select(SkyReport.id).where(SkyReport.expires_at < now - timedelta(hours=24)).limit(500))).all())
            if gone or stale:
                await s.execute(delete(SkyVote).where(SkyVote.report_id.in_(gone + stale)))
                await s.execute(delete(SkyReport).where(SkyReport.id.in_(gone + stale)))
            report = SkyReport(client_id=client_id, kind=kind, lat=lat, lon=lon, place=(place or "").strip()[:120] or None, plausible=plausible, created_at=now, expires_at=now + timedelta(minutes=LIFE_MIN[kind]))
            s.add(report)
            await s.commit()
            return report.id

    report_id = await settled(store)
    await announce()
    return {"id": report_id, "plausible": plausible}


async def vote(client_id: str, report_id: int, agrees: bool, lat: float, lon: float) -> None:
    if not votes_by_client.allow(client_id):
        raise Refused("limit", "Please try again in a while")

    async def store() -> None:
        async with Session() as s:
            report = await s.get(SkyReport, report_id)
            if report is None or _aware(report.expires_at) < datetime.now(timezone.utc):
                raise Refused("gone", "This report has ended")
            if report.client_id == client_id:
                raise Refused("own", "This is your own report")
            if km(report.lat, report.lon, lat, lon) > VOTE_KM:
                raise Refused("far", "Only people nearby can answer this")
            given = await s.scalar(select(SkyVote).where(SkyVote.report_id == report_id, SkyVote.client_id == client_id))
            if given is None:
                s.add(SkyVote(report_id=report_id, client_id=client_id, agrees=agrees))
                if agrees:
                    life = timedelta(minutes=LIFE_MIN[report.kind])
                    now = utcnow()
                    longer = min(_aware(now) + life / 2, _aware(report.created_at) + 3 * life)
                    if longer > _aware(report.expires_at):
                        report.expires_at = longer if now.tzinfo else longer.replace(tzinfo=None)
            else:
                given.agrees = agrees
            await s.commit()

    await settled(store)
    await announce()


async def remove(client_id: str, report_id: int) -> bool:
    async with Session() as s:
        report = await s.get(SkyReport, report_id)
        if report is None or report.client_id != client_id:
            return False
        await s.execute(delete(SkyVote).where(SkyVote.report_id == report_id))
        await s.delete(report)
        await s.commit()
    await announce()
    return True
