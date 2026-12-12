"""Claim evaluation rules.

Task 3 (current): the B1 document checklist (exact per claim type) plus a
deliberately naive payout and a simple fast-track/manual route, so the customer
filing flow works end to end.

Task 6 replaces evaluate() with the official engine from 02-rules.docx:
full M2-M5/M9 payout (per-line depreciation, zero-dep, clamping), B2 flags,
and triage R1-R8 first-match-wins. Do not build on the naive parts below.
"""

# B1: documents required by claim type (kit Part B).
REQUIRED_DOCS = {
    "accident": ["RC", "DRIVING_LICENCE", "REPAIR_ESTIMATE", "PHOTOS"],
    "theft": ["RC", "DRIVING_LICENCE", "FIR", "BOTH_KEYS"],
    "flood": ["RC", "PHOTOS", "REPAIR_ESTIMATE"],
    "glass": ["RC", "PHOTOS", "REPAIR_ESTIMATE"],
}

COMPULSORY_DEDUCTIBLE = 1000  # M-3
FAST_TRACK_LIMIT = 25000  # R7 upper bound


def missing_documents(claim: dict) -> list[str]:
    """Docs required by the claim type that were not submitted (canonical order)."""
    submitted = set(claim.get("documents_submitted") or [])
    return [d for d in REQUIRED_DOCS.get(claim.get("claim_type", ""), []) if d not in submitted]


def naive_payout(claim: dict, policy: dict) -> int:
    """TODO(Task 6): replace with the official M2-M5/M9 payout.

    Interim: gross estimate minus the compulsory deductible, clamped to
    [0, IDV]. Theft: IDV minus the deductible (M-2).
    """
    idv = int(policy["idv_inr"])
    if claim.get("claim_type") == "theft":
        return max(0, idv - COMPULSORY_DEDUCTIBLE)
    gross = sum(int(line.get("amount_inr") or 0) for line in claim.get("estimate") or [])
    return max(0, min(idv, gross - COMPULSORY_DEDUCTIBLE))


def evaluate(claim: dict, policy: dict, garage: dict | None) -> dict:
    """Interim triage. TODO(Task 6): official B2 flags + R1-R8 first-match-wins.

    Returns the Part C response fields (minus claim_id).
    """
    missing = missing_documents(claim)
    payout = naive_payout(claim, policy)
    flags: list[str] = []  # Task 6 computes the real B2 flags here

    if missing:
        # R3 (interim): anything missing -> DOCS_PENDING with the exact list.
        status = "DOCS_PENDING"
        notifications = ["ACK", "DOCS_MISSING"]
    elif payout <= FAST_TRACK_LIMIT and bool(garage and garage["network"]):
        # R7 (interim): small payout at a network garage -> fast track.
        status = "FAST_TRACK_APPROVED"
        notifications = ["ACK", "APPROVED"]
    else:
        status = "MANUAL_REVIEW"
        notifications = ["ACK"]

    return {
        "status": status,
        "flags": flags,
        "estimated_payable_inr": payout,
        "missing_documents": missing,
        "notifications": notifications,
    }


def notification_payload(template: str, claim: dict, evaluation: dict) -> dict:
    """Body for a B4 outbox row. Templates: ACK, DOCS_MISSING, APPROVED, ..."""
    if template == "DOCS_MISSING":
        return {"missing_documents": evaluation["missing_documents"]}
    if template == "APPROVED":
        return {"amount_inr": evaluation["estimated_payable_inr"]}
    return {"claim_id": claim.get("claim_id")}
