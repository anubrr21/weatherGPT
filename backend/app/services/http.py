import asyncio
import logging
import ssl
import time
from collections import deque
from pathlib import Path
from typing import Any, Awaitable, Callable

import certifi
import httpx

from app.config import get_settings

log = logging.getLogger("weathergpt.http")

_client: httpx.AsyncClient | None = None

BUSY = "The weather service is busy right now. Please try again in a minute."

EXTRA_INTERMEDIATES = Path(__file__).resolve().parent.parent / "data" / "emsign_ssl_ca_g1.pem"


def tls_context() -> ssl.SSLContext:
    context = ssl.create_default_context(cafile=certifi.where())
    if EXTRA_INTERMEDIATES.exists():
        context.load_verify_locations(cafile=str(EXTRA_INTERMEDIATES))
    return context


def client() -> httpx.AsyncClient:
    global _client
    if _client is None:
        _client = httpx.AsyncClient(
            timeout=get_settings().http_timeout_s,
            headers={"User-Agent": "WeatherGPT/0.1 (+https://github.com/anubrr21)"},
            follow_redirects=True,
            verify=tls_context(),
        )
    return _client


class WeatherBusy(httpx.HTTPError):
    pass


class RequestMeter:
    def __init__(self, per_minute: float, bulk_share: float = 0.75, bulk_from: float = 20, max_wait_s: float = 45):
        self.per_minute = per_minute
        self.bulk_share = bulk_share
        self.bulk_from = bulk_from
        self.max_wait_s = max_wait_s
        self.day = ""
        self.day_total = 0.0
        self._recent: deque[tuple[float, float]] = deque()

    def used(self) -> float:
        cutoff = time.monotonic() - 60
        while self._recent and self._recent[0][0] <= cutoff:
            self._recent.popleft()
        return sum(weight for _, weight in self._recent)

    def _count(self, weight: float) -> None:
        today = time.strftime("%Y-%m-%d", time.gmtime())
        if today != self.day:
            self.day, self.day_total = today, 0.0
        self.day_total += weight
        self._recent.append((time.monotonic(), weight))

    async def admit(self, weight: float) -> None:
        cap = self.per_minute * (self.bulk_share if weight >= self.bulk_from else 1)
        give_up = time.monotonic() + self.max_wait_s
        while True:
            used = self.used()
            if used + weight <= cap or not used or time.monotonic() >= give_up:
                self._count(weight)
                return
            await asyncio.sleep(0.25)

    def status(self) -> dict[str, float]:
        return {"last_minute": round(self.used()), "per_minute": self.per_minute, "today": round(self.day_total)}


def request_weight(params: dict[str, Any]) -> float:
    def count(name: str) -> int:
        return len([x for x in str(params.get(name) or "").split(",") if x])

    variables = sum(count(k) for k in ("hourly", "daily", "current", "minutely_15")) * max(1, count("models"))
    days = int(params.get("forecast_days") or 7) + int(params.get("past_days") or 0)
    return max(1, count("latitude")) * max(1.0, variables / 10, variables / 10 * days / 14)


def _meter() -> RequestMeter:
    global _weather_meter
    if _weather_meter is None:
        _weather_meter = RequestMeter(120 if get_settings().role == "worker" else 420)
    return _weather_meter


_weather_meter: RequestMeter | None = None


async def get_weather(url: str, **kwargs: Any) -> httpx.Response:
    weight = request_weight(kwargs.get("params") or {})
    for wait in (4, 12, 25, None):
        await _meter().admit(weight)
        response = await _get(url, **kwargs)
        if response.status_code != 429:
            return response
        reason = response.text.lower()
        if wait is None or "hourly" in reason or "daily" in reason:
            break
        await asyncio.sleep(wait)
    log.warning("weather service limit reached: %s", response.text[:160])
    raise WeatherBusy(BUSY)


async def get_retry(url: str, **kwargs: Any) -> httpx.Response:
    if httpx.URL(url).host.endswith("open-meteo.com"):
        return await get_weather(url, **kwargs)
    return await _get(url, **kwargs)


async def _get(url: str, **kwargs: Any) -> httpx.Response:
    for attempt in range(3):
        try:
            response = await client().get(url, **kwargs)
            if response.status_code < 500 or attempt == 2:
                return response
        except (httpx.TimeoutException, httpx.TransportError):
            if attempt == 2:
                raise
        await asyncio.sleep(0.6 * (attempt + 1))
    raise RuntimeError("unreachable")


def weather_usage() -> dict[str, float]:
    return _meter().status()


async def close_client() -> None:
    global _client
    if _client is not None:
        await _client.aclose()
        _client = None


class TTLCache:
    def __init__(self, ttl_s: float, max_items: int = 512, stale_s: float = 0, patience_s: float = 12):
        self.ttl_s = ttl_s
        self.stale_s = stale_s
        self.patience_s = patience_s
        self.max_items = max_items
        self._store: dict[str, tuple[float, Any]] = {}
        self._locks: dict[str, asyncio.Lock] = {}

    def put(self, key: str, value: Any) -> None:
        self._store[key] = (time.monotonic() + self.ttl_s, value)

    async def get_or_set(self, key: str, factory: Callable[[], Awaitable[Any]]) -> Any:
        hit = self._store.get(key)
        if hit and hit[0] > time.monotonic():
            return hit[1]
        lock = self._locks.setdefault(key, asyncio.Lock())
        async with lock:
            hit = self._store.get(key)
            if hit and hit[0] > time.monotonic():
                return hit[1]
            if hit and self.stale_s and hit[0] + self.stale_s > time.monotonic():
                try:
                    value = await asyncio.wait_for(factory(), self.patience_s)
                except (httpx.HTTPError, TimeoutError) as exc:
                    log.info("using the last good answer for %s: %s", key[:60], type(exc).__name__)
                    return hit[1]
            else:
                value = await factory()
            if len(self._store) >= self.max_items:
                oldest = min(self._store, key=lambda k: self._store[k][0])
                self._store.pop(oldest, None)
            self._store[key] = (time.monotonic() + self.ttl_s, value)
            return value


def coord_key(lat: float, lon: float, *extra: Any) -> str:
    return ":".join([f"{lat:.2f}", f"{lon:.2f}", *map(str, extra)])
