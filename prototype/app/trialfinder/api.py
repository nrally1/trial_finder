"""FastAPI app: one JSON endpoint plus the static web page.

Privacy: the description is used for one request and then dropped. Nothing is
written to disk, a database or the logs.
"""
from __future__ import annotations

import logging
import os
from pathlib import Path

import httpx
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import DISCLAIMER
from .ctgov import CtGovClient, SnapshotClient, TrialSource
from .matching import rank
from .parsing import Parser, get_parser
from .profile import PatientProfile

log = logging.getLogger(__name__)
STATIC = Path(__file__).parent / "static"


class MatchRequest(BaseModel):
    description: str = Field(min_length=3, max_length=2000)
    max_results: int = Field(default=10, ge=1, le=25)


class MatchResponse(BaseModel):
    profile: PatientProfile
    understood: str
    results: list[dict]
    source: str
    parser: str
    disclaimer: str = DISCLAIMER


def create_app(parser: Parser | None = None, source: TrialSource | None = None,
               fallback: TrialSource | None = None) -> FastAPI:
    parser = parser or get_parser()
    if source is None:
        source = SnapshotClient() if os.getenv("TRIAL_FINDER_DATA") == "snapshot" else CtGovClient()
    fallback = fallback if fallback is not None else SnapshotClient()

    app = FastAPI(title="Clinical Trial Finder", version="0.1.0")

    @app.get("/api/health")
    def health() -> dict:
        return {"ok": True, "parser": parser.name, "source": source.name}

    @app.post("/api/match", response_model=MatchResponse)
    def match(req: MatchRequest) -> MatchResponse:
        profile = parser.parse(req.description)
        if not profile.conditions:
            raise HTTPException(422, "Please mention a condition, for example 'type 2 diabetes'.")
        used = source
        try:
            trials = source.search(profile, limit=40)
        except (httpx.HTTPError, ValueError) as exc:
            log.warning("Live search failed (%s); using the saved snapshot", type(exc).__name__)
            used = fallback
            trials = fallback.search(profile, limit=40)
        results = rank(profile, trials)[: req.max_results]
        return MatchResponse(
            profile=profile,
            understood=profile.summary(),
            results=[r.to_dict() for r in results],
            source=used.name,
            parser=parser.name,
        )

    @app.get("/")
    def index() -> FileResponse:
        return FileResponse(STATIC / "index.html")

    app.mount("/static", StaticFiles(directory=STATIC), name="static")
    return app


app = create_app()
