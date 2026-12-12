"""ClaimDesk backend — FastAPI app (port 8000).

Task 1: health + CORS. Task 2: SQLite persistence (server/db.py) and the
POST /api/admin/reset judge endpoint.

Judge contract (Part C of the kit — field names are frozen):
  POST /api/admin/reset   -> {"ok": true}
  POST /api/claims        -> (Task 3/6)
  POST /api/admin/run-sla -> (Task 7)
"""
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

import db


@asynccontextmanager
async def lifespan(_app: FastAPI):
    # Creates schema + seeds only when the DB is empty, so data survives restarts.
    db.init_db()
    yield


app = FastAPI(title="ClaimDesk API", version="0.2.0", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://localhost:3000",  # customer app
        "http://localhost:3001",  # ops app
    ],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/health")
def health() -> dict:
    return {"status": "ok"}


@app.post("/api/admin/reset")
def admin_reset() -> dict:
    """Judge contract (Part C): restore the database to exactly the seed data."""
    db.reset_db()
    return {"ok": True}
