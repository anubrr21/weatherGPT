import asyncio
import json

import pytest

from app.services import agent, providers, tools


def feed(monkeypatch, chunks):
    async def fake(*args, **kwargs):
        for chunk in chunks:
            yield json.dumps(chunk)

    monkeypatch.setattr(providers, "_post_stream", fake)


async def drain(provider):
    return [chunk async for kind, chunk in provider.turn() if kind == "text"]


def gemini(text, reason=None):
    return {"candidates": [{"content": {"parts": [{"text": text}]}, **({"finishReason": reason} if reason else {})}]}


def compatible(text, reason=None):
    return {"choices": [{"delta": {"content": text}, "finish_reason": reason}]}


@pytest.mark.parametrize("cls, piece, reason", [(providers.Gemini, gemini, "STOP"), (providers.Groq, compatible, "stop")])
def test_an_unfinished_stream_is_noticed(monkeypatch, cls, piece, reason):
    feed(monkeypatch, [piece("Sunday 18.9")])
    with pytest.raises(providers.CutShort):
        asyncio.run(drain(cls("m", "s", [], "q", [])))
    feed(monkeypatch, [piece("Sunday 18.9"), piece(" degrees.", reason)])
    assert asyncio.run(drain(cls("m", "s", [], "q", []))) == ["Sunday 18.9", " degrees."]


class Fake:
    name = "fake"
    label = "Fake"

    def __init__(self, model, *args, **kwargs):
        self.model = model


def run(monkeypatch, cuts):
    used = []

    async def fake_run(provider, ctx):
        used.append(provider.model)
        yield agent._event("delta", text="Half")
        if len(used) <= cuts:
            raise providers.CutShort("cut")
        yield agent._event("delta", text=" and whole")

    async def ask():
        ctx = tools.ChatContext(lat=17.4, lon=78.5, language="en")
        return [e async for e in agent.chat("weather for five days", [], ctx)]

    monkeypatch.setattr(agent, "run_provider", fake_run)
    monkeypatch.setattr(agent, "system_prompt", lambda ctx: "")
    monkeypatch.setattr(agent, "_answers", {})
    monkeypatch.setattr(providers, "available", lambda language="en": [(Fake, "a"), (Fake, "b")])
    events = asyncio.run(ask())
    text = ""
    for event in events:
        text = "" if event["type"] == "reset" else text + event.get("text", "") if event["type"] == "delta" else text
    stored = "".join(e.get("text", "") for _, saved in agent._answers.values() for e in saved if e["type"] == "delta")
    return used, text, stored


def test_a_cut_answer_is_asked_again_and_only_the_whole_one_is_kept(monkeypatch):
    assert run(monkeypatch, 1) == (["a", "a"], "Half and whole", "Half and whole")


def test_a_model_that_keeps_cutting_hands_over(monkeypatch):
    assert run(monkeypatch, 3) == (["a", "a", "a", "b"], "Half and whole", "Half and whole")
