import asyncio

import httpx
import pytest

from app.services import http

URL = "https://api.open-meteo.com/v1/forecast"


@pytest.fixture
def service(monkeypatch):
    replies, calls, waits = [], [], []

    async def fake(url, **kwargs):
        calls.append(url)
        return replies.pop(0) if len(replies) > 1 else replies[0]

    async def no_wait(seconds):
        waits.append(seconds)

    monkeypatch.setattr(http, "_get", fake)
    monkeypatch.setattr(http, "_weather_meter", http.RequestMeter(1000))
    monkeypatch.setattr(http.asyncio, "sleep", no_wait)
    return replies, calls, waits


def busy(reason="Minutely API request limit exceeded. Please try again in one minute."):
    return httpx.Response(429, json={"error": True, "reason": reason})


def test_waits_and_retries_when_the_minute_limit_is_hit(service):
    replies, calls, waits = service
    replies += [busy(), busy(), httpx.Response(200, json={"ok": True})]
    assert asyncio.run(http.get_retry(URL)).json() == {"ok": True}
    assert len(calls) == 3 and waits == [4, 12]


def test_daily_limit_fails_at_once_with_a_clear_message(service):
    replies, calls, waits = service
    replies.append(busy("Daily API request limit exceeded. Please try again tomorrow."))
    with pytest.raises(http.WeatherBusy, match="busy right now"):
        asyncio.run(http.get_retry(URL))
    assert len(calls) == 1 and not waits


def test_other_sites_are_not_metered(service):
    replies, _, _ = service
    replies.append(httpx.Response(429))
    assert asyncio.run(http.get_retry("https://example.org/x")).status_code == 429
    assert http.weather_usage()["last_minute"] == 0


def test_request_weight_counts_places_variables_and_days():
    assert http.request_weight({"latitude": 17.4, "hourly": "a,b"}) == 1
    assert http.request_weight({"latitude": "1,2,3", "hourly": "a,b"}) == 3
    assert http.request_weight({"latitude": 1, "hourly": ",".join("a" * 20), "forecast_days": 7}) == 2
    assert http.request_weight({"latitude": 1, "hourly": ",".join("a" * 10), "models": "x,y", "forecast_days": 28}) == 4


def test_meter_holds_large_requests_and_lets_small_ones_through(monkeypatch):
    now = [100.0]

    async def tick(seconds):
        now[0] += seconds

    monkeypatch.setattr(http.time, "monotonic", lambda: now[0])
    monkeypatch.setattr(http.asyncio, "sleep", tick)
    meter = http.RequestMeter(100, max_wait_s=90)
    asyncio.run(meter.admit(70))
    asyncio.run(meter.admit(5))
    assert now[0] == 100
    asyncio.run(meter.admit(50))
    assert now[0] == pytest.approx(160, abs=0.5)
    assert meter.day_total == 125


def test_cache_serves_the_last_good_answer_when_the_service_is_busy():
    async def run():
        cache = http.TTLCache(ttl_s=0, stale_s=60, patience_s=0.05)

        async def good():
            return "fresh"

        async def fails():
            raise http.WeatherBusy(http.BUSY)

        async def slow():
            await asyncio.sleep(5)

        assert await cache.get_or_set("k", good) == "fresh"
        assert await cache.get_or_set("k", fails) == "fresh"
        assert await cache.get_or_set("k", slow) == "fresh"
        with pytest.raises(http.WeatherBusy):
            await cache.get_or_set("other", fails)
        strict = http.TTLCache(ttl_s=0)
        await strict.get_or_set("k", good)
        with pytest.raises(http.WeatherBusy):
            await strict.get_or_set("k", fails)

    asyncio.run(run())
