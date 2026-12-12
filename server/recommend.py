"""Per-input recommendations for the customer filing form (additive, app-only).

Turns the live preview evaluation into field-targeted advice. Everything cites
a kit rule (M-6 exclusions, M-7 policy window, B1 documents, B2 flags, R6 NCB
advisory, R7 fast-track) — no invented policy, no duplicated engine logic: the
caller passes the draft claim plus the SAME rules.evaluate() result that
POST /api/claims would produce, so the advice can never drift from triage.

Each recommendation: {"field", "level", "message"} with level in
danger / warn / info / ok ("field" names the form input the advice is about).
"""
import rules


def _network_suggestions(policy: dict | None, garages: list[dict], exclude_id: str | None) -> list[str]:
    """Up to two network garage IDs, preferring the policy holder's city."""
    city = (policy or {}).get("city")
    in_city = [
        g["garage_id"]
        for g in garages
        if g.get("network") and g.get("city") == city and g.get("garage_id") != exclude_id
    ]
    pool = in_city or [
        g["garage_id"] for g in garages if g.get("network") and g.get("garage_id") != exclude_id
    ]
    return pool[:2]


def build(
    form: dict,
    policy: dict | None,
    garage: dict | None,
    garages: list[dict],
    evaluation: dict | None,
    _existing: list[dict],
) -> list[dict]:
    recs: list[dict] = []

    if policy is None:
        recs.append(
            {
                "field": "policy_no",
                "level": "info",
                "message": "Pick your policy — the live estimate and every tip below unlock from it.",
            }
        )
        return recs

    idv = int(policy["idv_inr"])
    gross = sum(int((l or {}).get("amount_inr") or 0) for l in (form.get("estimate") or []))
    decl = form.get("declarations") or {}
    cause = (decl.get("cause") or "").lower()
    claim_type = form.get("claim_type") or ""
    flags = set((evaluation or {}).get("flags") or [])
    status = (evaluation or {}).get("status")
    payout = (evaluation or {}).get("estimated_payable_inr")

    # --- M-7 / R1: policy window -------------------------------------------------
    incident = form.get("incident_date")
    if incident:
        try:
            if not rules.policy_active(policy, incident):
                recs.append(
                    {
                        "field": "incident_date",
                        "level": "danger",
                        "message": (
                            f"{incident} is outside your policy window "
                            f"({policy['start_date']} → {policy['end_date']}). Claims for days outside it "
                            "are rejected as POLICY_INACTIVE — double-check the date."
                        ),
                    }
                )
            elif 0 <= (rules.parse_date(incident) - rules.parse_date(policy["start_date"])).days < rules.EARLY_CLAIM_DAYS:
                recs.append(
                    {
                        "field": "incident_date",
                        "level": "info",
                        "message": "Within 15 days of the policy start this gets an EARLY_CLAIM flag and a manual look — expected, nothing to fix.",
                    }
                )
        except ValueError:
            recs.append(
                {
                    "field": "incident_date",
                    "level": "warn",
                    "message": "That date didn't parse — pick it from the calendar.",
                }
            )

    # --- B2 LATE_INTIMATION ------------------------------------------------------
    if incident and form.get("reported_at"):
        try:
            gap = (rules.parse_date(form["reported_at"]) - rules.parse_date(incident)).days
            if gap > rules.LATE_INTIMATION_DAYS:
                recs.append(
                    {
                        "field": "reported_at",
                        "level": "warn",
                        "message": (
                            f"Reported {gap} days after the incident — more than 7 days raises a "
                            "LATE_INTIMATION flag and sends the claim to manual review."
                        ),
                    }
                )
        except ValueError:
            pass

    # --- M-6 / R2: exclusions ----------------------------------------------------
    if not decl.get("driver_had_valid_licence", True):
        recs.append(
            {
                "field": "declarations",
                "level": "danger",
                "message": "Claims where the driver had no valid licence are rejected (M-6). If the licence was valid, tick the box.",
            }
        )
    if decl.get("alcohol_involved"):
        recs.append(
            {
                "field": "declarations",
                "level": "danger",
                "message": "Alcohol- or drug-involved claims are rejected (M-6).",
            }
        )
    if decl.get("commercial_use"):
        recs.append(
            {
                "field": "declarations",
                "level": "danger",
                "message": "Commercial use (taxi, deliveries) is excluded (M-6) — this claim would be rejected.",
            }
        )
    if cause in rules.EXCLUSION_CAUSES:
        recs.append(
            {
                "field": "declarations",
                "level": "danger",
                "message": (
                    f"“{cause.replace('_', ' ')}” is a breakdown / wear-and-tear cause — not covered (M-6). "
                    "Pick the event's real cause (collision, fire, flood…)."
                ),
            }
        )

    # --- B1 / R3: documents ------------------------------------------------------
    if claim_type in rules.REQUIRED_DOCS:
        missing = rules.missing_documents(form)
        if missing:
            recs.append(
                {
                    "field": "documents",
                    "level": "warn",
                    "message": (
                        f"Tick {', '.join(m.replace('_', ' ') for m in missing)} — missing documents park the "
                        "claim in DOCS PENDING until they arrive (R3)."
                    ),
                }
            )
        else:
            recs.append(
                {
                    "field": "documents",
                    "level": "ok",
                    "message": "All required documents ticked — nothing paperwork-side slows this down.",
                }
            )

    # --- M-8 / R7: garage --------------------------------------------------------
    if garage is None:
        recs.append(
            {
                "field": "garage",
                "level": "info",
                "message": "Choose a garage — network garages keep cashless and fast-track open (R7).",
            }
        )
    elif not garage["network"]:
        options = ", ".join(_network_suggestions(policy, garages, garage["garage_id"]))
        recs.append(
            {
                "field": "garage",
                "level": "warn",
                "message": (
                    f"{garage['name']} is out of network: you pay upfront and claim reimbursement, and "
                    f"fast-track needs a network garage. Network options: {options}."
                ),
            }
        )
    else:
        recs.append(
            {
                "field": "garage",
                "level": "ok",
                "message": "Network garage — cashless available, and fast-track stays open.",
            }
        )

    # --- estimate ---------------------------------------------------------------
    if gross <= 0:
        recs.append(
            {
                "field": "estimate",
                "level": "info",
                "message": "Add at least one repair line (with an amount) to see a payout estimate.",
            }
        )
    elif claim_type != "theft" and gross > rules.TOTAL_LOSS_RATIO * idv:
        recs.append(
            {
                "field": "estimate",
                "level": "warn",
                "message": (
                    f"The estimate (₹{gross:,}) is over 75% of the car's IDV (₹{idv:,}) — a "
                    "TOTAL_LOSS_CANDIDATE goes to senior review. If part of it is cosmetic, drop it."
                ),
            }
        )
    if claim_type == "theft":
        recs.append(
            {
                "field": "estimate",
                "level": "info",
                "message": "Theft pays IDV − ₹1,000 (M-2) and always goes to senior review — keep the FIR and both keys ready.",
            }
        )

    # --- flag-driven advice -------------------------------------------------------
    if "DUPLICATE_SUSPECTED" in flags:
        recs.append(
            {
                "field": "incident_date",
                "level": "warn",
                "message": "Another claim on this policy has an incident within 3 days — expect a duplicate check (B2).",
            }
        )
    if "HIGH_VALUE" in flags:
        recs.append(
            {
                "field": "estimate",
                "level": "info",
                "message": "Payout above ₹1,00,000 goes to senior review for a specialist sign-off (B2 HIGH_VALUE).",
            }
        )
    if "ZERO_DEP_EXHAUSTED" in flags:
        recs.append(
            {
                "field": "estimate",
                "level": "info",
                "message": "The zero-dep add-on already covered 2 approved claims this year — depreciation now applies (M-5).",
            }
        )
    if "NCB_ADVISORY" in flags and policy is not None:
        stake = rules.ncb_at_stake_inr(policy)
        recs.append(
            {
                "field": "estimate",
                "level": "info",
                "message": (
                    f"Payout ₹{(payout or 0):,} is below your no-claim bonus at stake (₹{stake:,}). "
                    "You'll be asked to confirm — a claim-free year could be worth more at renewal (R6)."
                ),
            }
        )

    # --- overall outcome ----------------------------------------------------------
    if status == "FAST_TRACK_APPROVED":
        recs.append(
            {
                "field": "general",
                "level": "ok",
                "message": f"On track: fast-track approval with an estimated payout of ₹{(payout or 0):,}.",
            }
        )
    elif status == "SENIOR_REVIEW":
        recs.append(
            {
                "field": "general",
                "level": "info",
                "message": "As filled, this goes to senior review — a specialist picks it up. Filing is still fine.",
            }
        )
    elif status == "MANUAL_REVIEW":
        recs.append(
            {
                "field": "general",
                "level": "info",
                "message": "As filled, a human adjuster reviews this one first — expected for this situation.",
            }
        )
    elif status == "REJECT_RECOMMENDED":
        recs.append(
            {
                "field": "general",
                "level": "danger",
                "message": "As filled, this claim would be recommended for rejection — fix the red items before filing.",
            }
        )
    if status and status != "REJECT_RECOMMENDED" and payout == 0 and gross > 0:
        recs.append(
            {
                "field": "estimate",
                "level": "info",
                "message": "Depreciation plus the ₹1,000 deductible currently eat the whole estimate (₹0 payout) — check the amounts.",
            }
        )

    return recs
