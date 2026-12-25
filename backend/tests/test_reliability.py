import asyncio

import pytest
from sqlalchemy.exc import IntegrityError

from app.db import settled
from app.services import providers


def clash():
    return IntegrityError("insert", {}, Exception("duplicate"))


def test_simultaneous_saves_are_retried():
    calls = []

    async def work():
        calls.append(1)
        if len(calls) < 3:
            raise clash()
        return "saved"

    assert asyncio.run(settled(work)) == "saved"
    assert len(calls) == 3


def test_a_save_that_never_settles_still_fails():
    async def work():
        raise clash()

    with pytest.raises(IntegrityError):
        asyncio.run(settled(work, attempts=2))


def test_indian_languages_try_gemini_first(monkeypatch):
    models = [(providers.Groq, "a"), (providers.Mistral, "b"), (providers.Gemini, "c"), (providers.Gemini, "d")]
    monkeypatch.setattr(providers, "chain", lambda: models)
    monkeypatch.setattr(providers, "_cooldown", {})
    assert [model for _, model in providers.available("te")] == ["c", "d", "a", "b"]
    assert {model for _, model in providers.available("en")} == {"a", "b", "c", "d"}
