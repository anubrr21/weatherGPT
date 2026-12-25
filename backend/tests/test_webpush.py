import asyncio
import json
from types import SimpleNamespace

import httpx
import pytest
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.hazmat.primitives.asymmetric.utils import encode_dss_signature

from app.services import webpush as module

P256DH = "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4"
AUTH = "BTBZMqHH6r4Tts7J_aSIgg"
ENDPOINT = "https://fcm.googleapis.com/fcm/send/abc"


def test_encryption_matches_the_rfc_8291_example():
    body = module.encrypt(
        b"When I grow up, I want to be a watermelon", P256DH, AUTH,
        sender=module.private_key("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw"), salt=module.unb64("DGv6ra1nlYgDCS1FRnbzlw"),
    )
    assert module.b64(body) == (
        "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_"
        "yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN"
    )


def test_authorization_is_signed_for_the_push_service():
    key = ec.generate_private_key(module.CURVE)
    header = module.authorization(ENDPOINT, key, "https://example.in", 1_800_000_000)
    token, public = header.removeprefix("vapid t=").split(", k=")
    signing_input, _, signature = token.rpartition(".")
    raw = module.unb64(signature)
    der = encode_dss_signature(int.from_bytes(raw[:32], "big"), int.from_bytes(raw[32:], "big"))
    key.public_key().verify(der, signing_input.encode(), ec.ECDSA(hashes.SHA256()))
    claims = json.loads(module.unb64(signing_input.split(".")[1]))
    assert claims == {"aud": "https://fcm.googleapis.com", "exp": 1_800_000_000 + 12 * 3600, "sub": "https://example.in"}
    assert module.unb64(public) == module.raw_public(key)


@pytest.mark.parametrize("endpoint,ok", [
    (ENDPOINT, True),
    ("https://web.push.apple.com/abc", True),
    ("https://wns2-pn1p.notify.windows.com/w/?token=x", True),
    ("https://updates.push.services.mozilla.com/wpush/v2/x", True),
    ("http://fcm.googleapis.com/x", False),
    ("https://fcm.googleapis.com:8443/x", False),
    ("https://fcm.googleapis.com.evil.in/x", False),
    ("https://evilpush.apple.com/x", False),
    ("https://user@fcm.googleapis.com/x", False),
    ("https://127.0.0.1/x", False),
])
def test_only_real_push_services_are_accepted(endpoint, ok):
    assert module.allowed_endpoint(endpoint) is ok


def test_bad_browser_keys_are_rejected():
    assert module.valid_keys(P256DH, AUTH)
    assert not module.valid_keys("A" * 87, AUTH)
    assert not module.valid_keys(P256DH, "AAAA")


@pytest.mark.parametrize("status,expected", [(201, (True, False)), (410, (False, True)), (403, (False, False))])
def test_send_reports_delivery_and_expired_devices(monkeypatch, status, expected):
    key = module.b64(ec.generate_private_key(module.CURVE).private_numbers().private_value.to_bytes(32, "big"))
    monkeypatch.setattr(module, "get_settings", lambda: SimpleNamespace(vapid_private_key=key, vapid_subject="https://example.in"))
    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(status)

    mock = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    monkeypatch.setattr(module, "client", lambda: mock)
    device = SimpleNamespace(endpoint=ENDPOINT, p256dh=P256DH, auth=AUTH)
    assert asyncio.run(module.WebPush().send(device, {"title": "Rain", "kind": "rain_soon"})) == expected
    assert len(seen) == 1
    assert seen[0].headers["content-encoding"] == "aes128gcm"
    assert seen[0].headers["urgency"] == "high"


def test_longest_notice_fits_one_push_record():
    notice = {"id": 1, "kind": "official", "severity": "Severe", "title": "\u0935" * 200, "body": "\u0935" * 900, "place": {"name": "\u0935" * 160, "lat": 17.38501, "lon": 78.48671}, "data": {"alert_id": "1"}}
    assert len(json.dumps(module.build_payload(notice), ensure_ascii=False).encode()) < 3900
