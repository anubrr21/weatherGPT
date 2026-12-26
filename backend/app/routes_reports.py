from fastapi import APIRouter, HTTPException, Query, Request
from pydantic import BaseModel, Field

from app.services import sky_reports

router = APIRouter()
STATUS = {"limit": 429, "gone": 404, "own": 409, "far": 403}


class ReportIn(BaseModel):
    client_id: str = Field(..., min_length=8, max_length=64)
    kind: str = Field(..., max_length=16)
    lat: float = Field(..., ge=-90, le=90)
    lon: float = Field(..., ge=-180, le=180)
    place: str | None = Field(None, max_length=120)


class VoteIn(BaseModel):
    client_id: str = Field(..., min_length=8, max_length=64)
    agrees: bool
    lat: float = Field(..., ge=-90, le=90)
    lon: float = Field(..., ge=-180, le=180)


class OwnerIn(BaseModel):
    client_id: str = Field(..., min_length=8, max_length=64)


def refuse(error: sky_reports.Refused) -> HTTPException:
    return HTTPException(status_code=STATUS.get(error.code, 422), detail=str(error))


@router.get("/api/sky")
async def list_reports(client_id: str | None = Query(None, min_length=8, max_length=64)):
    return {"reports": await sky_reports.active(client_id)}


@router.post("/api/sky")
async def add_report(body: ReportIn, request: Request):
    try:
        return await sky_reports.add(body.client_id, request.client.host if request.client else "unknown", body.kind, body.lat, body.lon, body.place)
    except sky_reports.Refused as error:
        raise refuse(error) from error


@router.post("/api/sky/{report_id}/vote")
async def vote_report(report_id: int, body: VoteIn):
    try:
        await sky_reports.vote(body.client_id, report_id, body.agrees, body.lat, body.lon)
    except sky_reports.Refused as error:
        raise refuse(error) from error
    return {"saved": True}


@router.post("/api/sky/{report_id}/remove")
async def remove_report(report_id: int, body: OwnerIn):
    if not await sky_reports.remove(body.client_id, report_id):
        raise HTTPException(status_code=404, detail="Report not found")
    return {"removed": True}
