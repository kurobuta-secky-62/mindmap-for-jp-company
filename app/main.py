from __future__ import annotations

import logging
from pathlib import Path
from typing import List

from fastapi import FastAPI, HTTPException, Query
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.models import CompanyAnalysisResponse, PricePoint, SuggestItem
from app.stock_service import (
    get_company_analysis,
    get_price_history,
    search_suggestions,
)

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

BASE_DIR = Path(__file__).resolve().parent.parent
ASSETS_DIR = BASE_DIR / "assets"
DATA_DIR = BASE_DIR / "data"

app = FastAPI(
    title="日本上場企業 マインドマップ & 株価・四季報分析ツール",
    description="証券コードを入力して日本の上場企業のマインドマップ・株価・四季報風データを表示するWebツール",
    version="1.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
async def health_check() -> dict:
    return {"status": "ok"}


@app.get("/api/suggest", response_model=List[SuggestItem])
async def api_suggest(q: str = Query(default="", max_length=60)) -> List[SuggestItem]:
    return await run_in_threadpool(search_suggestions, q)


@app.get("/api/company/{code}", response_model=CompanyAnalysisResponse)
async def api_get_company(
    code: str,
    period: str = Query(default="1y", pattern="^(1mo|3mo|6mo|1y|3y|5y|50y)$"),
) -> CompanyAnalysisResponse:
    try:
        return await run_in_threadpool(get_company_analysis, code, period)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except LookupError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Unexpected error analyzing code %s", code)
        raise HTTPException(
            status_code=500,
            detail="企業データの取得中にエラーが発生しました。時間をおいて再度お試しください。",
        ) from exc


@app.get("/api/company/{code}/history", response_model=List[PricePoint])
async def api_get_history(
    code: str,
    period: str = Query(default="1y", pattern="^(1mo|3mo|6mo|1y|3y|5y|50y)$"),
) -> List[PricePoint]:
    try:
        return await run_in_threadpool(get_price_history, code, period)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Unexpected error fetching history for %s", code)
        raise HTTPException(status_code=500, detail="株価履歴の取得に失敗しました。") from exc


if ASSETS_DIR.exists():
    app.mount("/assets", StaticFiles(directory=str(ASSETS_DIR)), name="assets")
if DATA_DIR.exists():
    app.mount("/data", StaticFiles(directory=str(DATA_DIR)), name="data")


@app.get("/")
async def serve_index() -> FileResponse:
    return FileResponse(BASE_DIR / "index.html")
