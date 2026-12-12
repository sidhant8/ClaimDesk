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
import base64
import binascii
import json
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

import db
import agents
import recommend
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


# --- app-only additive endpoints (used by the two UIs) ----------------------
# NOTE: /api/claims/preview must be declared BEFORE /api/claims/{claim_id}
# or the path parameter swallows the literal route.


class ClaimPreview(BaseModel):
    """Draft filing form state — every field optional so the preview works
    on a half-filled form."""

    policy_no: str | None = None
    claim_type: str | None = None
    incident_date: str | None = None
    reported_at: str | None = None
    garage_id: str | None = None
    description: str = ""
    declarations: dict = {}
    documents_submitted: list[str] = []
    estimate: list[dict] = []


@app.post("/api/claims/preview")
def preview_claim(preview: ClaimPreview) -> dict:
    """App-only (additive): run the EXACT filing rules (rules.evaluate) on the
    current draft and return the projected evaluation plus per-field
    recommendations (server/recommend.py). Purely read-only — nothing persists,
    claim sequences do not advance."""
    form = preview.model_dump()
    conn = db.connect()
    try:
        policy = db.get_policy(conn, form["policy_no"]) if form["policy_no"] else None
        garage = db.get_garage(conn, form["garage_id"])
        garages = db.list_garages(conn)
        existing = db.claims_for_policy(conn, form["policy_no"]) if policy and form["policy_no"] else []

        evaluation = None
        if policy:
            # Fill gaps so the engine can run on a partial form; dates that
            # don't parse leave evaluation None and recommend() flags the field.
            draft = {
                **form,
                "claim_id": "PREVIEW",
                "claim_type": form["claim_type"] or "accident",
                "incident_date": form["incident_date"] or policy["start_date"],
                "reported_at": form["reported_at"] or f"{policy['start_date']}T12:00:00",
            }
            try:
                evaluation = rules.evaluate(draft, policy, garage, existing)
            except ValueError:
                evaluation = None

        return {
            "policy_found": policy is not None,
            "evaluation": evaluation,
            "recommendations": recommend.build(form, policy, garage, garages, evaluation, existing),
        }
    finally:
        conn.close()


class ImageUpload(BaseModel):
    """Body for the car-photo upload endpoint (base64; no extra deps needed)."""

    filename: str = "photo.jpg"
    mime: str = "image/jpeg"
    data_base64: str


@app.post("/api/claims/{claim_id}/images")
def upload_image(claim_id: str, image: ImageUpload) -> dict:
    """App-only (additive): attach a car photo to a claim. Accepts base64
    (the customer app resizes in-browser, so payloads stay small)."""
    mime = image.mime.strip().lower()
    if not mime.startswith("image/"):
        raise HTTPException(status_code=400, detail="mime must be an image/* type")
    try:
        raw = base64.b64decode(image.data_base64, validate=True)
    except (binascii.Error, ValueError):
        raise HTTPException(status_code=400, detail="data_base64 is not valid base64")
    if len(raw) > db.MAX_IMAGE_BYTES:
        raise HTTPException(status_code=400, detail="image too large (max 6 MB after decoding)")

    conn = db.connect()
    try:
        try:
            return db.add_image(conn, claim_id, image.filename, mime, len(raw), image.data_base64)
        except LookupError:
            raise HTTPException(status_code=404, detail=f"unknown claim_id: {claim_id}")
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
    finally:
        conn.close()


@app.get("/api/claims/{claim_id}/images")
def list_images(claim_id: str) -> dict:
    """App-only (additive): the photos attached to a claim."""
    conn = db.connect()
    try:
        if not conn.execute("SELECT 1 FROM claims WHERE claim_id=?", (claim_id,)).fetchone():
            raise HTTPException(status_code=404, detail=f"unknown claim_id: {claim_id}")
        return {"images": db.list_images(conn, claim_id)}
    finally:
        conn.close()


# --- AI assistants (Level 3, product-owner approved; additive) ---------------
# Heuristic-first: grounded answers composed from live data + the rules engine.
# If CLAIMDESK_LLM_KEY / OPENAI_API_KEY is set, an LLM refines the wording and
# the heuristic composer remains the guaranteed fallback.


class FilingAsk(BaseModel):
    """One customer question plus the current filing-form draft."""

    question: str
    draft: ClaimPreview


@app.post("/api/assistant/filing")
def assistant_filing(ask: FilingAsk) -> dict:
    """Filing assistant: answers grounded in the live draft + rules engine."""
    form = ask.draft.model_dump()
    conn = db.connect()
    try:
        policy = db.get_policy(conn, form["policy_no"]) if form["policy_no"] else None
        garage = db.get_garage(conn, form["garage_id"])
        garages = db.list_garages(conn)
        existing = db.claims_for_policy(conn, form["policy_no"]) if policy else []

        evaluation = None
        if policy:
            draft = {
                **form,
                "claim_id": "ASSIST",
                "claim_type": form["claim_type"] or "accident",
                "incident_date": form["incident_date"] or policy["start_date"],
                "reported_at": form["reported_at"] or f"{policy['start_date']}T12:00:00",
            }
            try:
                evaluation = rules.evaluate(draft, policy, garage, existing)
            except ValueError:
                evaluation = None

        return agents.filing_reply(ask.question, form, policy, garage, garages, evaluation, existing)
    finally:
        conn.close()


class OpsAsk(BaseModel):
    """One ops question about a stored claim."""

    claim_id: str
    question: str


@app.post("/api/assistant/ops")
def assistant_ops(ask: OpsAsk) -> dict:
    """Claims-receiver assistant: answers grounded in the stored claim."""
    conn = db.connect()
    try:
        claim = db.get_claim(conn, ask.claim_id.strip().upper())
        if claim is None:
            raise HTTPException(status_code=404, detail=f"unknown claim_id: {ask.claim_id}")
        policy = db.get_policy(conn, claim["policy_no"])
        garage = db.get_garage(conn, claim.get("garage_id"))
        existing = db.claims_for_policy(conn, claim["policy_no"])

        # Seed claims carry no stored evaluation (they were seeded, not filed):
        # evaluate live with the real engine (excluding the claim itself from
        # the existing-claims input) so every agent answer stays grounded.
        if policy and not claim.get("evaluation"):
            clean = {k: v for k, v in claim.items() if k not in ("evaluation", "photos", "outbox", "audit", "policy", "status_history")}
            others = [c for c in existing if c.get("claim_id") != claim["claim_id"]]
            try:
                claim["evaluation"] = rules.evaluate(clean, policy, garage, others)
            except ValueError:
                claim["evaluation"] = None

        return agents.ops_reply(ask.question, claim, policy, garage, existing)
    finally:
        conn.close()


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
