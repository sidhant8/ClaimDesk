"""ClaimDesk backend — FastAPI app (port 8000).

Task 1: health + CORS. Task 2: SQLite persistence (server/db.py) and
POST /api/admin/reset. Task 3: POST /api/claims (customer filing via the judge
contract endpoint) + read endpoints for the UIs.

Judge contract (Part C of the kit — field names are frozen):
  POST /api/admin/reset   -> {"ok": true}
  POST /api/claims        -> {claim_id, status, flags, estimated_payable_inr,
                              missing_documents, notifications}
  POST /api/admin/run-sla -> (Task 7)

App-only additions: GET /health, GET /api/claims, GET /api/claims/{id},
GET /api/policies, GET /api/garages.
"""
import json
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

import db
import rules


@asynccontextmanager
async def lifespan(_app: FastAPI):
    # Creates schema + seeds only when the DB is empty, so data survives restarts.
    db.init_db()
    yield


app = FastAPI(title="ClaimDesk API", version="0.3.0", lifespan=lifespan)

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


# --- judge contract (Part C) -----------------------------------------------


@app.post("/api/admin/reset")
def admin_reset() -> dict:
    """Judge contract (Part C): restore the database to exactly the seed data."""
    db.reset_db()
    return {"ok": True}


@app.post("/api/claims")
def file_claim(claim: dict) -> dict:
    """Judge contract (Part C). Body: one claim object in the shape of
    practice_claims.json. Evaluates the claim (interim rules; official engine
    lands in Task 6), persists it, and returns exactly the contract fields."""
    for field in ("policy_no", "claim_type", "incident_date", "reported_at", "declarations"):
        if not claim.get(field):
            raise HTTPException(status_code=400, detail=f"missing field: {field}")

    conn = db.connect()
    try:
        policy = db.get_policy(conn, claim["policy_no"])
        if policy is None:
            raise HTTPException(status_code=400, detail=f"unknown policy_no: {claim['policy_no']}")
        if conn.execute("SELECT 1 FROM claims WHERE claim_id=?", (claim.get("claim_id"),)).fetchone():
            raise HTTPException(status_code=409, detail=f"claim_id already exists: {claim['claim_id']}")

        garage = db.get_garage(conn, claim.get("garage_id"))
        existing = db.claims_for_policy(conn, claim["policy_no"])
        evaluation = rules.evaluate(claim, policy, garage, existing)
        claim = {**claim, "claim_id": claim.get("claim_id") or db.next_claim_id(conn)}
        db.create_claim(conn, claim, evaluation)
        conn.commit()
        return {
            "claim_id": claim["claim_id"],
            "status": evaluation["status"],
            "flags": evaluation["flags"],
            "estimated_payable_inr": evaluation["estimated_payable_inr"],
            "missing_documents": evaluation["missing_documents"],
            "notifications": evaluation["notifications"],
        }
    finally:
        conn.close()


# --- app-only read endpoints (additive; used by the two UIs) ----------------


@app.get("/api/claims")
def list_claims() -> dict:
    conn = db.connect()
    try:
        return {"claims": db.list_claims(conn)}
    finally:
        conn.close()


@app.get("/api/claims/{claim_id}")
def get_claim(claim_id: str) -> dict:
    conn = db.connect()
    try:
        claim = db.get_claim(conn, claim_id)
        if claim is None:
            raise HTTPException(status_code=404, detail=f"unknown claim_id: {claim_id}")
        return claim
    finally:
        conn.close()


class ClaimUpdate(BaseModel):
    """Body for the audited ops update endpoint."""

    new_status: str
    note: str = ""
    actor: str


class SLARequest(BaseModel):
    """Body for the judge-contract SLA job: {"now": "2026-12-12T18:00:00"}."""

    now: str


@app.post("/api/admin/run-sla")
def run_sla(req: SLARequest) -> dict:
    """Judge contract (Part C): run the B5 SLA job as of `now` (naive IST).
    S1 reminders, S2 auto-close, S3 breach alerts. Idempotent per `now`:
    reminders advance a counter, auto-closed claims leave DOCS_PENDING, and
    breach alerts are raised once per claim."""
    try:
        rules.parse_ts(req.now)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))

    conn = db.connect()
    try:
        return {"actions": db.apply_sla(conn, req.now, db.sla_rows(conn))}
    finally:
        conn.close()


@app.post("/api/claims/{claim_id}/updates")
def update_claim(claim_id: str, update: ClaimUpdate) -> dict:
    """App-only (additive): ops status update with an audit trail.

    Sets status + status_updated_at, appends one audit_log row, and writes
    B4 outbox rows where the kit maps the new status to a template
    (never for REJECT_RECOMMENDED — a human is confirming right here)."""
    new_status = update.new_status.strip()
    actor = update.actor.strip()
    if not new_status or not actor:
        raise HTTPException(status_code=400, detail="new_status and actor are required")

    conn = db.connect()
    try:
        result = db.update_claim_status(conn, claim_id, new_status, update.note.strip(), actor)
        if result is None:
            raise HTTPException(status_code=404, detail=f"unknown claim_id: {claim_id}")
        return result
    finally:
        conn.close()


@app.get("/api/policies")
def list_policies() -> dict:
    conn = db.connect()
    try:
        policies = [db.get_policy(conn, row["policy_no"]) for row in conn.execute("SELECT policy_no FROM policies ORDER BY policy_no")]
        return {"policies": policies}
    finally:
        conn.close()


@app.get("/api/garages")
def list_garages() -> dict:
    conn = db.connect()
    try:
        garages = [
            {**g, "network": bool(g["network"])} for g in db.list_garages(conn)
        ]
        return {"garages": garages}
    finally:
        conn.close()
