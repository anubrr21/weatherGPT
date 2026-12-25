from datetime import datetime, timezone

from app import clock
from app.services import agent, tools


def freeze(monkeypatch, moment):
    class Frozen(datetime):
        @classmethod
        def now(cls, tz=None):
            return moment.astimezone(tz) if tz else moment.replace(tzinfo=None)

    monkeypatch.setattr(clock, "datetime", Frozen)


def test_day_names_match_the_calendar():
    assert clock.day_name("2026-12-26") == "Saturday 26 December"
    assert clock.day_name("2027-01-01T06:00") == "Friday 1 January"


def test_clock_uses_india_time_on_a_utc_server(monkeypatch):
    freeze(monkeypatch, datetime(2026, 12, 25, 20, 0, tzinfo=timezone.utc))
    assert clock.now() == datetime(2026, 12, 26, 1, 30)
    assert clock.calendar(2) == "2026-12-26 = Saturday 26 December (today); 2026-12-27 = Sunday 27 December (tomorrow)"


def test_prompt_states_india_time_and_weekdays(monkeypatch):
    freeze(monkeypatch, datetime(2026, 12, 25, 20, 0, tzinfo=timezone.utc))
    prompt = agent.system_prompt(tools.ChatContext(language="en"))
    assert "Saturday 26 December 2026, 01:30" in prompt
    assert "2026-12-28 = Monday 28 December" in prompt
