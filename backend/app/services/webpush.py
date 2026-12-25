import asyncio
import base64
import hashlib
import json
import logging
import os
import time
from typing import Any
from urllib.parse import urlsplit

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import decode_dss_signature
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from sqlalchemy import delete, select

from app.config import get_settings
from app.db import Session, WebDevice, utcnow
from app.services.http import client

log = logging.getLogger("weathergpt.webpush")

HOSTS = ("fcm.googleapis.com", "updates.push.services.mozilla.com")
HOST_SUFFIXES = (".push.services.mozilla.com", ".push.apple.com", ".notify.windows.com")
MAX_DEVICES = 10
RECORD_SIZE = 4096
CURVE = ec.SECP256R1()


def b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def raw_public(key: ec.EllipticCurvePrivateKey) -> bytes:
    return key.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)


def private_key(encoded: str) -> ec.EllipticCurvePrivateKey:
    return ec.derive_private_key(int.from_bytes(unb64(encoded.strip()), "big"), CURVE)


def allowed_endpoint(endpoint: str) -> bool:
    try:
        parts = urlsplit(endpoint)
        port = parts.port
    except ValueError:
        return False
    host = (parts.hostname or "").lower()
    if parts.scheme != "https" or port not in (None, 443) or parts.username or parts.password:
        return False
    return host in HOSTS or host.endswith(HOST_SUFFIXES)


def valid_keys(p256dh: str, auth: str) -> bool:
    try:
        ec.EllipticCurvePublicKey.from_encoded_point(CURVE, unb64(p256dh))
        return len(unb64(auth)) == 16
    except ValueError:
        return False


def _hkdf(salt: bytes, secret: bytes, info: bytes, length: int) -> bytes:
    return HKDF(algorithm=hashes.SHA256(), length=length, salt=salt, info=info).derive(secret)


def encrypt(payload: bytes, p256dh: str, auth: str, sender: ec.EllipticCurvePrivateKey | None = None, salt: bytes | None = None) -> bytes:
    sender = sender or ec.generate_private_key(CURVE)
    salt = salt or os.urandom(16)
    receiver_raw, sender_raw = unb64(p256dh), raw_public(sender)
    shared = sender.exchange(ec.ECDH(), ec.EllipticCurvePublicKey.from_encoded_point(CURVE, receiver_raw))
    secret = _hkdf(unb64(auth), shared, b"WebPush: info\x00" + receiver_raw + sender_raw, 32)
    key = _hkdf(salt, secret, b"Content-Encoding: aes128gcm\x00", 16)
    nonce = _hkdf(salt, secret, b"Content-Encoding: nonce\x00", 12)
    header = salt + RECORD_SIZE.to_bytes(4, "big") + bytes([len(sender_raw)]) + sender_raw
    return header + AESGCM(key).encrypt(nonce, payload + b"\x02", None)


def authorization(endpoint: str, key: ec.EllipticCurvePrivateKey, subject: str, now: int) -> str:
    parts = urlsplit(endpoint)
    header = {"typ": "JWT", "alg": "ES256"}
    claims = {"aud": f"{parts.scheme}://{parts.netloc}", "exp": now + 12 * 3600, "sub": subject}
    signing_input = ".".join(b64(json.dumps(part, separators=(",", ":")).encode()) for part in (header, claims))
    r, s = decode_dss_signature(key.sign(signing_input.encode(), ec.ECDSA(hashes.SHA256())))
    return f"vapid t={signing_input}.{b64(r.to_bytes(32, 'big') + s.to_bytes(32, 'big'))}, k={b64(raw_public(key))}"


def build_payload(notice: dict[str, Any]) -> dict[str, Any]:
    place = notice["place"]
    return {
        "notice_id": str(notice["id"]),
        "kind": notice["kind"],
        "severity": notice["severity"],
        "title": notice["title"][:120],
        "body": notice["body"][:600],
        "place": place["name"],
        "lat": round(place["lat"], 4),
        "lon": round(place["lon"], 4),
        "alert_id": (notice.get("data") or {}).get("alert_id"),
    }


class WebPush:
    def __init__(self) -> None:
        self.sent = 0
        self.failed = 0
        self.removed = 0
        self.last_error: str | None = None
        self._limit = asyncio.Semaphore(16)

    @property
    def key(self) -> ec.EllipticCurvePrivateKey | None:
        encoded = get_settings().vapid_private_key.strip()
        if not encoded:
            return None
        try:
            return private_key(encoded)
        except ValueError as exc:
            self.last_error = f"VAPID key unreadable: {exc}"
            return None

    @property
    def enabled(self) -> bool:
        return self.key is not None

    @property
    def public_key(self) -> str | None:
        key = self.key
        return b64(raw_public(key)) if key else None

    async def subscribe(self, client_id: str, endpoint: str, p256dh: str, auth: str, platform: str) -> None:
        device_id = hashlib.sha256(endpoint.encode()).hexdigest()
        async with Session() as s:
            device = await s.get(WebDevice, device_id) or WebDevice(id=device_id, endpoint=endpoint)
            device.client_id, device.p256dh, device.auth, device.platform = client_id, p256dh, auth, platform
            device.last_seen_at = utcnow()
            s.add(device)
            await s.flush()
            stale = (await s.scalars(select(WebDevice.id).where(WebDevice.client_id == client_id).order_by(WebDevice.last_seen_at.desc()).offset(MAX_DEVICES))).all()
            if stale:
                await s.execute(delete(WebDevice).where(WebDevice.id.in_(stale)))
            await s.commit()

    async def unsubscribe(self, endpoint: str) -> None:
        async with Session() as s:
            await s.execute(delete(WebDevice).where(WebDevice.endpoint == endpoint))
            await s.commit()

    async def send(self, device: Any, payload: dict[str, Any], ttl: int = 6 * 3600) -> tuple[bool, bool]:
        key = self.key
        if key is None or not allowed_endpoint(device.endpoint):
            return False, False
        body = encrypt(json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode(), device.p256dh, device.auth)
        headers = {
            "Authorization": authorization(device.endpoint, key, get_settings().vapid_subject, int(time.time())),
            "Content-Encoding": "aes128gcm",
            "Content-Type": "application/octet-stream",
            "TTL": str(ttl),
            "Urgency": "normal" if payload.get("kind") == "briefing" else "high",
        }
        for attempt in range(3):
            try:
                async with self._limit:
                    response = await client().post(device.endpoint, content=body, headers=headers, timeout=20, follow_redirects=False)
            except Exception as exc:
                self.last_error = f"{type(exc).__name__}: {exc}"
            else:
                if response.status_code in (200, 201, 202, 204):
                    self.sent += 1
                    return True, False
                self.last_error = f"{urlsplit(device.endpoint).hostname} {response.status_code}: {response.text[:200]}"
                if response.status_code in (404, 410):
                    self.failed += 1
                    return False, True
                if response.status_code != 429 and response.status_code < 500:
                    break
            if attempt < 2:
                await asyncio.sleep(1 + attempt)
        self.failed += 1
        log.info("web push failed: %s", self.last_error)
        return False, False

    async def _devices(self, client_ids: set[str]) -> list[WebDevice]:
        async with Session() as s:
            return list((await s.scalars(select(WebDevice).where(WebDevice.client_id.in_(client_ids)))).all())

    async def _forget(self, ids: set[str]) -> None:
        if not ids:
            return
        async with Session() as s:
            await s.execute(delete(WebDevice).where(WebDevice.id.in_(ids)))
            await s.commit()
        self.removed += len(ids)

    async def deliver(self, notices: list[dict[str, Any]]) -> set[int]:
        if not notices or not self.enabled:
            return set()
        devices = await self._devices({n["client_id"] for n in notices})
        jobs = [(n, d) for n in notices for d in devices if d.client_id == n["client_id"]]
        results = await asyncio.gather(*(self.send(d, build_payload(n), n.get("ttl", 6 * 3600)) for n, d in jobs))
        await self._forget({d.id for (_, d), (_, gone) in zip(jobs, results) if gone})
        return {n["id"] for (n, _), (ok, _) in zip(jobs, results) if ok}

    async def test(self, client_id: str) -> dict[str, int]:
        if not self.enabled:
            return {"sent": 0, "devices": 0}
        devices = await self._devices({client_id})
        payload = {
            "kind": "test", "severity": "Info", "title": "WeatherGPT notifications are on",
            "body": "Official IMD and NDMA warnings and rain alerts for your places will arrive here, even when the app is closed.",
        }
        results = await asyncio.gather(*(self.send(d, payload, 600) for d in devices))
        await self._forget({d.id for d, (_, gone) in zip(devices, results) if gone})
        return {"sent": sum(ok for ok, _ in results), "devices": len(devices)}

    def status(self) -> dict[str, Any]:
        return {"configured": self.enabled, "sent": self.sent, "failed": self.failed, "removed": self.removed, "last_error": self.last_error}


webpush = WebPush()
