import re

from fastapi import APIRouter, BackgroundTasks, HTTPException, Request
from pydantic import BaseModel, Field, field_validator

from app.services import feedback

router = APIRouter()


class FeedbackIn(BaseModel):
    client_id: str = Field(..., min_length=8, max_length=64)
    stars: int = Field(..., ge=1, le=5)
    text: str = Field("", max_length=2000)
    tags: list[str] = Field(default_factory=list, max_length=12)
    email: str = Field("", max_length=160)
    page: str = Field("", max_length=40)
    language: str = Field("en", max_length=5)

    @field_validator("email")
    @classmethod
    def real_address(cls, value: str) -> str:
        value = value.strip()
        if value and not feedback.ADDRESS.fullmatch(value):
            raise ValueError("Please check the email address.")
        return value


@router.post("/api/feedback")
async def add_feedback(body: FeedbackIn, request: Request, later: BackgroundTasks):
    phone = bool(re.search(r"Mobi|Android|iPhone", request.headers.get("user-agent", "")))
    try:
        saved = await feedback.save(body.client_id, request.client.host if request.client else "unknown", body.stars, body.text, body.tags, body.email, body.page, body.language, phone)
    except feedback.TooMany as error:
        raise HTTPException(status_code=429, detail=str(error)) from error
    later.add_task(feedback.deliver_quietly, saved)
    return {"saved": True}
