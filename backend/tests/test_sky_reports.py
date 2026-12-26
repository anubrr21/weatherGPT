import asyncio
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.db import Base, SkyReport
from app.services import alerts, sky_reports

VIZAG = (17.6912, 83.2185)
HERE = "client-aaaa"


@pytest.fixture
def run(monkeypatch, tmp_path):
    engine = create_async_engine(f"sqlite+aiosqlite:///{(tmp_path / 'sky.db').as_posix()}")
    monkeypatch.setattr(sky_reports, "Session", async_sessionmaker(engine, expire_on_commit=False))
    monkeypatch.setattr(sky_reports, "by_client", sky_reports.Meter(6))
    monkeypatch.setattr(sky_reports, "by_address", sky_reports.Meter(30))
    monkeypatch.setattr(sky_reports, "votes_by_client", sky_reports.Meter(40))
    monkeypatch.setattr(sky_reports, "utcnow", lambda: datetime.now(timezone.utc).replace(tzinfo=None))
    told = []

    async def check(kind, lat, lon):
        return None

    async def announce(event):
        told.append(event)

    monkeypatch.setattr(sky_reports, "check", check)
    monkeypatch.setattr(sky_reports.fanout, "announce", announce)

    def go(work):
        async def whole():
            async with engine.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)
            try:
                return await work()
            finally:
                await engine.dispose()

        return asyncio.run(whole())

    go.told = told
    return go


def test_a_report_is_rounded_and_keeps_the_reporter_private(run):
    async def work():
        await sky_reports.add(HERE, "1.1.1.1", "rain", *VIZAG, "Visakhapatnam")
        return await sky_reports.active("someone-else")

    [report] = run(work)
    assert (report["lat"], report["lon"]) == (17.69, 83.22)
    assert HERE not in str(report)
    assert report["mine"] is False and report["standing"] == "new"
    assert run.told == [{"type": "sky"}]


def test_two_people_nearby_confirm_each_other(run):
    async def work():
        await sky_reports.add(HERE, "1.1.1.1", "rain", *VIZAG, None)
        await sky_reports.add("client-bbbb", "2.2.2.2", "heavy", 17.72, 83.25, None)
        await sky_reports.add("client-cccc", "3.3.3.3", "rain", 28.6, 77.2, None)
        return {r["place"] or r["lat"]: r["standing"] for r in await sky_reports.active()}

    assert run(work) == {17.69: "confirmed", 17.72: "confirmed", 28.6: "new"}


def test_a_second_report_from_the_same_spot_replaces_the_first(run):
    async def work():
        await sky_reports.add(HERE, "1.1.1.1", "drizzle", *VIZAG, None)
        await sky_reports.add(HERE, "1.1.1.1", "heavy", 17.70, 83.21, None)
        return await sky_reports.active(HERE)

    [report] = run(work)
    assert report["kind"] == "heavy" and report["mine"]


def test_people_nearby_can_reject_a_false_report(run):
    async def work():
        made = await sky_reports.add(HERE, "1.1.1.1", "hail", *VIZAG, None)
        for who in ("client-bbbb", "client-cccc"):
            await sky_reports.vote(who, made["id"], False, 17.7, 83.2)
        return await sky_reports.active("client-dddd"), await sky_reports.active(HERE)

    others, own = run(work)
    assert others == [] and own[0]["standing"] == "doubted"


@pytest.mark.parametrize("who, at, code", [(HERE, VIZAG, "own"), ("client-bbbb", (28.6, 77.2), "far")])
def test_votes_must_come_from_someone_else_nearby(run, who, at, code):
    async def work():
        made = await sky_reports.add(HERE, "1.1.1.1", "rain", *VIZAG, None)
        await sky_reports.vote(who, made["id"], True, *at)

    with pytest.raises(sky_reports.Refused) as refused:
        run(work)
    assert refused.value.code == code


@pytest.mark.parametrize("clock", [lambda: datetime.now(timezone.utc), lambda: datetime.now(timezone.utc).replace(tzinfo=None)])
def test_agreement_confirms_and_keeps_a_report_longer(run, monkeypatch, clock):
    monkeypatch.setattr(sky_reports, "utcnow", clock)

    async def work():
        made = await sky_reports.add(HERE, "1.1.1.1", "rain", *VIZAG, None)
        async with sky_reports.Session() as s:
            report = await s.get(SkyReport, made["id"])
            report.expires_at = clock() + timedelta(minutes=5)
            await s.commit()
        await sky_reports.vote("client-bbbb", made["id"], True, 17.7, 83.2)
        await sky_reports.vote("client-bbbb", made["id"], True, 17.7, 83.2)
        return await sky_reports.active("client-bbbb")

    [report] = run(work)
    left = datetime.fromisoformat(report["until"]) - datetime.now(timezone.utc)
    assert (report["yes"], report["voted"], report["standing"]) == (1, True, "confirmed")
    assert timedelta(minutes=25) < left < timedelta(minutes=31)


def test_reports_are_limited(run):
    async def work():
        for step in range(7):
            await sky_reports.add(HERE, "1.1.1.1", "rain", 17 + step, 80, None)

    with pytest.raises(sky_reports.Refused) as refused:
        run(work)
    assert refused.value.code == "limit"


def test_reports_outside_india_are_refused(run):
    with pytest.raises(sky_reports.Refused) as refused:
        run(lambda: sky_reports.add(HERE, "1.1.1.1", "rain", 51.5, -0.1, None))
    assert refused.value.code == "area"


def test_only_the_owner_can_remove_a_report(run):
    async def work():
        made = await sky_reports.add(HERE, "1.1.1.1", "rain", *VIZAG, None)
        return await sky_reports.remove("client-bbbb", made["id"]), await sky_reports.remove(HERE, made["id"]), await sky_reports.active()

    assert run(work) == (False, True, [])


def test_the_forecast_is_used_as_a_hint():
    assert sky_reports.agrees_with("rain", {"precipitation": 1.2, "cloud_cover": 90}) is True
    assert sky_reports.agrees_with("rain", {"precipitation": 0, "cloud_cover": 5}) is False
    assert sky_reports.agrees_with("rain", {"precipitation": 0, "cloud_cover": 80}) is None
    assert sky_reports.standing(SkyReport(plausible=False), 0, 0, 0) == "doubtful"
    assert sky_reports.standing(SkyReport(plausible=False), 2, 0, 0) == "confirmed"


def test_warnings_survive_a_failed_feed(monkeypatch):
    later = (datetime.now(timezone.utc) + timedelta(hours=2)).isoformat()
    before = (datetime.now(timezone.utc) - timedelta(hours=2)).isoformat()
    monkeypatch.setattr(alerts, "_feed_cache", alerts.TTLCache(ttl_s=0))
    monkeypatch.setattr(alerts, "_last_good", [])
    answers = [[{"id": "a", "expires": later}, {"id": "b", "expires": before}], RuntimeError("feed down")]

    async def load():
        answer = answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer

    monkeypatch.setattr(alerts, "_load_feed", load)

    async def work():
        await alerts.official_alerts()
        return await alerts.official_alerts()

    assert [a["id"] for a in asyncio.run(work())] == ["a"]
