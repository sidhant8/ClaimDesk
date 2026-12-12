"""Official ClaimDesk rules engine — Level 2 (plain Python).

Implements 02-rules.docx exactly:
  Part A  M1-M9  coverage, IDV, deductible, depreciation, zero-dep, exclusions,
                 policy activity, network garages, NCB
  Part B  B1     document checklist per claim type
          B2     flags computed on every new claim
          B3     triage R1-R8, first match wins
          B4     notification templates (outbox rows)
(SLA S1-S3 live in the Task 7 slice of this file's API surface.)

All functions are pure: the caller passes the claim, its policy, the garage,
and the existing claims that already sit in the database.
"""
from datetime import date, datetime

# --- constants straight from the kit ----------------------------------------

DEDUCTIBLE_INR = 1000  # M-3
HIGH_VALUE_INR = 100_000  # B2 HIGH_VALUE: payout more than 1,00,000
FAST_TRACK_LIMIT_INR = 25_000  # R7: payout <= 25,000
TOTAL_LOSS_RATIO = 0.75  # B2 TOTAL_LOSS_CANDIDATE: gross > 75% of IDV
EARLY_CLAIM_DAYS = 15  # B2: incident less than 15 days after start
LATE_INTIMATION_DAYS = 7  # B2: reported more than 7 days after incident
DUPLICATE_DAYS = 3  # B2: another claim within 3 days
ZERO_DEP_CLAIM_LIMIT = 2  # M-5: add-on covers the first 2 approved claims

# M-4 depreciation by part type; metal depends on car age (metal_rate).
PART_DEPRECIATION_PCT = {
    "plastic": 50,
    "rubber": 50,
    "fibreglass": 30,
    "glass": 0,
    "paint": 25,
    "labour": 0,
}
# M-4 metal table: upper bound of full months (inclusive) -> percentage.
METAL_BANDS = [
    (6, 0),
    (12, 5),
    (24, 10),
    (36, 15),
    (48, 25),
    (60, 35),
    (None, 40),  # more than 60 months
]

# B1: documents required by claim type.
REQUIRED_DOCS = {
    "accident": ["RC", "DRIVING_LICENCE", "REPAIR_ESTIMATE", "PHOTOS"],
    "theft": ["RC", "DRIVING_LICENCE", "FIR", "BOTH_KEYS"],
    "flood": ["RC", "PHOTOS", "REPAIR_ESTIMATE"],
    "glass": ["RC", "PHOTOS", "REPAIR_ESTIMATE"],
}

# M-5: statuses that count as "approved" for zero-dep usage.
APPROVED_STATUSES = {"FAST_TRACK_APPROVED", "APPROVED", "SETTLED"}
# B2 DUPLICATE_SUSPECTED ignores claims in these statuses.
DUPLICATE_IGNORED_STATUSES = {"REJECTED", "AUTO_CLOSED"}
# M-6: causes that are exclusions (mechanical/electrical breakdown, wear and tear).
EXCLUSION_CAUSES = {"mechanical_breakdown", "wear_and_tear"}


# --- helpers -----------------------------------------------------------------


def parse_date(s: str) -> date:
    """Parse the kit's date / naive-IST timestamp forms."""
    s = s.strip()
    for fmt in ("%Y-%m-%dT%H:%M:%S", "%Y-%m-%d %H:%M:%S", "%Y-%m-%d"):
        try:
            return datetime.strptime(s, fmt).date()
        except ValueError:
            continue
    raise ValueError(f"unparseable date: {s!r}")


def full_months(first_registration: str, incident: str) -> int:
    """M-4: car age in full months. A month counts only when the day of the
    month has been reached (2024-08-10 -> 2026-02-10 is 18; -> 2026-02-09 is 17)."""
    reg = parse_date(first_registration)
    inc = parse_date(incident)
    months = (inc.year - reg.year) * 12 + (inc.month - reg.month)
    if inc.day < reg.day:
        months -= 1
    return months


def metal_rate(months: int) -> int:
    for upper, pct in METAL_BANDS:
        if upper is None or months <= upper:
            return pct
    return 40


def line_rate(part_type: str, months: int) -> int:
    if part_type == "metal":
        return metal_rate(months)
    return PART_DEPRECIATION_PCT.get(part_type, 0)


def half_up_share(amount_inr: int, pct: int) -> int:
    """amount reduced by pct%, rounded half-up to the nearest rupee."""
    return (amount_inr * (100 - pct) + 50) // 100


def missing_documents(claim: dict) -> list[str]:
    """B1/R3: required docs of this claim type that were not submitted,
    in the kit's canonical order."""
    submitted = set(claim.get("documents_submitted") or [])
    return [d for d in REQUIRED_DOCS.get(claim.get("claim_type", ""), []) if d not in submitted]


def exclusions(claim: dict) -> list[str]:
    """M-6 exclusion reasons that apply (empty list = no exclusion)."""
    decl = claim.get("declarations") or {}
    reasons = []
    if not decl.get("driver_had_valid_licence", True):
        reasons.append("no_valid_licence")
    if decl.get("alcohol_involved"):
        reasons.append("alcohol_involved")
    if decl.get("commercial_use"):
        reasons.append("commercial_use")
    cause = (decl.get("cause") or "").lower()
    if cause in EXCLUSION_CAUSES:
        reasons.append("excluded_cause")
    return reasons


def policy_active(policy: dict, incident_date: str) -> bool:
    """M-7: incident must fall between start_date and end_date, inclusive."""
    start = parse_date(policy["start_date"])
    end = parse_date(policy["end_date"])
    day = parse_date(incident_date)
    return start <= day <= end


def approved_claims_in_policy_year(policy: dict, existing_claims: list[dict]) -> int:
    """M-5: count of prior APPROVED claims for this policy whose incident date
    falls inside the current policy year."""
    start = parse_date(policy["start_date"])
    end = parse_date(policy["end_date"])
    count = 0
    for c in existing_claims:
        if c.get("policy_no") != policy["policy_no"]:
            continue
        if c.get("status") not in APPROVED_STATUSES:
            continue
        day = parse_date(c["incident_date"])
        if start <= day <= end:
            count += 1
    return count


def ncb_at_stake_inr(policy: dict) -> int:
    """M-9: NCB the customer forfeits at renewal if this claim is paid:
    ncb_percent x base_od_premium_inr, rounded to the nearest rupee."""
    value = policy["ncb_percent"] * policy["base_od_premium_inr"] / 100
    return int(value + 0.5)


def compute_payout(claim: dict, policy: dict, zero_dep_applies: bool) -> int:
    """Part A payout: sum of each estimate line after M-4 depreciation, minus
    the M-3 deductible, clamped to [0, IDV]. Theft: IDV minus the deductible."""
    idv = int(policy["idv_inr"])
    if claim.get("claim_type") == "theft":  # M-2
        return max(0, idv - DEDUCTIBLE_INR)

    months = full_months(policy["vehicle"]["first_registration_date"], claim["incident_date"])
    total = 0
    for line in claim.get("estimate") or []:
        amount = int(line.get("amount_inr") or 0)
        pct = 0 if zero_dep_applies else line_rate(line.get("part_type", ""), months)  # M-5/M-4
        total += half_up_share(amount, pct)
    return max(0, min(idv, total - DEDUCTIBLE_INR))  # M-9 payout rule


# --- B2 flags ----------------------------------------------------------------


def compute_flags(
    claim: dict,
    policy: dict,
    existing_claims: list[dict],
    payout: int,
    zero_dep_exhausted: bool,
) -> list[str]:
    flags: list[str] = []

    incident = parse_date(claim["incident_date"])
    start = parse_date(policy["start_date"])

    if 0 <= (incident - start).days < EARLY_CLAIM_DAYS:  # less than 15 days after start
        flags.append("EARLY_CLAIM")

    reported = parse_date(claim["reported_at"])
    if (reported - incident).days > LATE_INTIMATION_DAYS:
        flags.append("LATE_INTIMATION")

    for c in existing_claims:  # another claim on the same policy, not rejected/auto-closed
        if c.get("policy_no") != claim.get("policy_no"):
            continue
        if c.get("status") in DUPLICATE_IGNORED_STATUSES:
            continue
        if abs((parse_date(c["incident_date"]) - incident).days) <= DUPLICATE_DAYS:
            flags.append("DUPLICATE_SUSPECTED")
            break

    if claim.get("claim_type") != "theft":
        gross = sum(int(l.get("amount_inr") or 0) for l in claim.get("estimate") or [])
        if gross > TOTAL_LOSS_RATIO * policy["idv_inr"]:
            flags.append("TOTAL_LOSS_CANDIDATE")

    if payout > HIGH_VALUE_INR:
        flags.append("HIGH_VALUE")

    if zero_dep_exhausted:
        flags.append("ZERO_DEP_EXHAUSTED")

    return flags


# --- triage (B3) -------------------------------------------------------------


def triage(claim: dict, policy: dict, garage: dict | None, payout: int, flags: list[str]) -> tuple[str, list[str]]:
    """R1-R8, first match wins. Returns (status, flags possibly extended)."""
    f = list(flags)

    if not policy_active(policy, claim["incident_date"]):  # R1
        f.append("POLICY_INACTIVE")
        return "REJECT_RECOMMENDED", f

    if exclusions(claim):  # R2
        f.append("EXCLUSION")
        return "REJECT_RECOMMENDED", f

    if missing_documents(claim):  # R3
        return "DOCS_PENDING", f

    is_theft = claim.get("claim_type") == "theft"
    if is_theft or "TOTAL_LOSS_CANDIDATE" in f or "HIGH_VALUE" in f:  # R4
        return "SENIOR_REVIEW", f

    if "EARLY_CLAIM" in f or "LATE_INTIMATION" in f or "DUPLICATE_SUSPECTED" in f:  # R5
        return "MANUAL_REVIEW", f

    stake = ncb_at_stake_inr(policy)
    if stake > 0 and payout < stake:  # R6
        f.append("NCB_ADVISORY")
        return "CUSTOMER_CONFIRMATION_PENDING", f

    if payout <= FAST_TRACK_LIMIT_INR and bool(garage and garage["network"]):  # R7
        return "FAST_TRACK_APPROVED", f

    return "MANUAL_REVIEW", f  # R8


# --- B4 notifications --------------------------------------------------------


def notification_payload(template: str, claim: dict, evaluation: dict) -> dict:
    """Body for a B4 outbox row."""
    if template == "DOCS_MISSING":
        return {"missing_documents": evaluation["missing_documents"]}
    if template == "APPROVED":
        return {"amount_inr": evaluation["estimated_payable_inr"]}
    if template == "NCB_ADVISORY":
        return {
            "payout_inr": evaluation["estimated_payable_inr"],
            "ncb_at_stake_inr": evaluation.get("ncb_at_stake_inr", 0),
        }
    return {"claim_id": claim.get("claim_id")}


def notifications_for(status: str) -> list[str]:
    """B4: outbox templates generated when a claim lands in `status`.
    REJECT_RECOMMENDED produces no automatic message (a human must confirm)."""
    if status == "DOCS_PENDING":
        return ["ACK", "DOCS_MISSING"]
    if status == "FAST_TRACK_APPROVED":
        return ["ACK", "APPROVED"]
    if status == "CUSTOMER_CONFIRMATION_PENDING":
        return ["ACK", "NCB_ADVISORY"]
    return ["ACK"]  # new claim, MANUAL/SENIOR_REVIEW, REJECT_RECOMMENDED


# --- SLA job (B5) ------------------------------------------------------------
# S1  DOCS_PENDING, <3 reminders, >=72h since last reminder (or status_updated_at
#     when no reminder has been sent)          -> REMINDER_SENT
# S2  DOCS_PENDING, 3 reminders, >=15 days since status_updated_at -> AUTO_CLOSED
# S3  MANUAL_REVIEW or SENIOR_REVIEW, >48h since status_updated_at -> SLA_BREACH
# Reminders intentionally do NOT touch status_updated_at: the kit anchors S1 on
# the last reminder but S2 on status_updated_at, so the 15-day auto-close clock
# must not be pushed forward by reminders.

MAX_REMINDERS = 3
REMINDER_AFTER_H = 72
AUTO_CLOSE_AFTER_DAYS = 15
BREACH_AFTER_H = 48
REVIEW_STATUSES = {"MANUAL_REVIEW", "SENIOR_REVIEW"}


def parse_ts(s: str) -> datetime:
    """Parse the kit's naive IST timestamp (no timezone suffix)."""
    s = s.strip()
    for fmt in ("%Y-%m-%dT%H:%M:%S", "%Y-%m-%d %H:%M:%S"):
        try:
            return datetime.strptime(s, fmt)
        except ValueError:
            continue
    raise ValueError(f"unparseable timestamp: {s!r}")


def sla_scan(now: str, claims: list[dict]) -> list[dict]:
    """Pure B5 evaluation. `claims` rows carry: claim_id, status,
    status_updated_at, reported_at, reminders_sent, last_reminder_at,
    breach_notified. Returns one action per eligible claim, in input order."""
    now_dt = parse_ts(now)
    actions: list[dict] = []

    for c in claims:
        status = c["status"]

        if status == "DOCS_PENDING":
            if (c.get("reminders_sent") or 0) < MAX_REMINDERS:  # S1
                anchor = c.get("last_reminder_at") or c.get("status_updated_at") or c.get("reported_at")
                if anchor:
                    elapsed = (now_dt - parse_ts(anchor)).total_seconds()
                    if elapsed >= REMINDER_AFTER_H * 3600:
                        actions.append(
                            {"claim_id": c["claim_id"], "action": "REMINDER_SENT"}
                        )
            else:  # S2: 3 reminders already sent
                anchor = c.get("status_updated_at") or c.get("reported_at")
                if anchor:
                    elapsed = (now_dt - parse_ts(anchor)).total_seconds()
                    if elapsed >= AUTO_CLOSE_AFTER_DAYS * 86400:
                        actions.append({"claim_id": c["claim_id"], "action": "AUTO_CLOSED"})
            continue

        if status in REVIEW_STATUSES:  # S3
            anchor = c.get("status_updated_at") or c.get("reported_at")
            if anchor:
                elapsed = (now_dt - parse_ts(anchor)).total_seconds()
                if elapsed > BREACH_AFTER_H * 3600 and not c.get("breach_notified"):
                    actions.append({"claim_id": c["claim_id"], "action": "SLA_BREACH"})

    return actions


# --- entry point -------------------------------------------------------------


def evaluate(claim: dict, policy: dict, garage: dict | None, existing_claims: list[dict] | None = None) -> dict:
    """Full evaluation of one new claim. Returns the Part C response fields
    (minus claim_id) plus ncb_at_stake_inr for the outbox payload."""
    existing_claims = existing_claims or []

    zero_dep_exhausted = bool(policy.get("zero_dep_addon")) and (
        approved_claims_in_policy_year(policy, existing_claims) >= ZERO_DEP_CLAIM_LIMIT
    )
    zero_dep_applies = bool(policy.get("zero_dep_addon")) and not zero_dep_exhausted  # M-5

    payout = compute_payout(claim, policy, zero_dep_applies)
    flags = compute_flags(claim, policy, existing_claims, payout, zero_dep_exhausted)
    status, flags = triage(claim, policy, garage, payout, flags)

    if status in ("REJECT_RECOMMENDED",):  # R1/R2 explicitly pay 0
        payout = 0

    return {
        "status": status,
        "flags": flags,
        "estimated_payable_inr": payout,
        "missing_documents": missing_documents(claim),
        "notifications": notifications_for(status),
        "ncb_at_stake_inr": ncb_at_stake_inr(policy),
    }
