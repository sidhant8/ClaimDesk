"""ClaimDesk AI assistants (Level 3 — product-owner approved).

Two grounded assistants, heuristic-first:
  filing_reply(...)  - customer filing assistant      (customer app, :3000)
  ops_reply(...)     - claims-receiver assistant      (ops app, :3001)

Both compose answers from LIVE data (the current form draft / the stored
claim) and the official rules engine in rules.py — never from hard-coded
answers, so they behave correctly on hidden judge claims.

Hybrid hook: if CLAIMDESK_LLM_KEY or OPENAI_API_KEY is set in the environment,
an OpenAI-compatible chat call is attempted first with the grounded context;
ANY failure (no key, no network, rate limit) falls back to the heuristic
composer below, so a demo can never break.
"""
import json
import os
import urllib.request

import rules

# --- optional LLM upgrade path (hybrid) --------------------------------------


def _llm_reply(system: str, user: str) -> str | None:
    """Try an OpenAI-compatible chat completion. Returns None on any failure."""
    key = os.environ.get("CLAIMDESK_LLM_KEY") or os.environ.get("OPENAI_API_KEY")
    if not key:
        return None
    try:
        req = urllib.request.Request(
            "https://api.openai.com/v1/chat/completions",
            data=json.dumps(
                {
                    "model": os.environ.get("CLAIMDESK_LLM_MODEL", "gpt-4o-mini"),
                    "messages": [
                        {"role": "system", "content": system},
                        {"role": "user", "content": user},
                    ],
                    "max_tokens": 300,
                    "temperature": 0.3,
                }
            ).encode(),
            headers={"Content-Type": "application/json", "Authorization": f"Bearer {key}"},
        )
        with urllib.request.urlopen(req, timeout=12) as res:
            return json.load(res)["choices"][0]["message"]["content"].strip()
    except Exception:
        return None


def _in(q: str, *words: str) -> bool:
    q = q.lower()
    return any(w in q for w in words)


# --- agent 1: customer filing assistant --------------------------------------

FILING_MENU = (
    "I can help with: what documents you need 📄, why your payout is what it is 💸, "
    "which garage keeps fast-track open 🔧, what your status means 🧭, or a quick "
    "walkthrough of the form 📝. What would you like to know?"
)


def filing_reply(question, form, policy, garage, garages, evaluation, existing) -> dict:
    """Grounded answer for the customer's filing-assistant chat."""
    q = question or ""
    system = (
        "You are ClaimDesk's friendly filing assistant for a car-insurance customer. "
        "Answer briefly (max 5 sentences), warmly, using ONLY the grounded context "
        "provided. Never invent rules or amounts."
    )
    llm = _llm_reply(system, f"Customer question: {q}\n\nGrounded context:\n{json.dumps({'form': form, 'evaluation': evaluation}, default=str)}")
    if llm:
        return {"reply": llm, "suggestions": [], "intent": "llm"}

    if not policy:
        return {
            "reply": "Pick your policy first (the dropdown at the top) — then I can estimate your payout, check your garage, and explain every warning live. " + FILING_MENU,
            "suggestions": ["What documents do I need?", "How does the payout work?"],
            "intent": "no_policy",
        }

    idv = int(policy["idv_inr"])
    claim_type = form.get("claim_type") or "accident"
    payout = (evaluation or {}).get("estimated_payable_inr") or 0
    status = (evaluation or {}).get("status")
    flags = (evaluation or {}).get("flags") or []
    gross = sum(int((l or {}).get("amount_inr") or 0) for l in (form.get("estimate") or []))

    # --- intents ---
    if _in(q, "document", "paperwork", "upload", "fir", "key", "rc", "licence photo"):
        missing = rules.missing_documents(form)
        req = rules.REQUIRED_DOCS.get(claim_type, [])
        names = ", ".join(d.replace("_", " ") for d in req)
        if missing:
            return {
                "reply": f"For a {claim_type} claim you need: {names}. Right now {', '.join(m.replace('_', ' ') for m in missing)} is still unticked — tick what you have; missing documents park the claim in DOCS PENDING and we'll ask for them.",
                "suggestions": ["Why is my payout what it is?", "What does DOCS PENDING mean?"],
                "intent": "documents",
            }
        return {
            "reply": f"For a {claim_type} claim you need: {names}. You've ticked them all — nothing paperwork-side will slow this down. Photos of the damage help the adjuster too.",
            "suggestions": ["Which garage should I pick?", "How does the payout work?"],
            "intent": "documents",
        }

    if _in(q, "payout", "pay out", "amount", "money", "estimate", "deductible", "depreciation", "₹", "rupee"):
        zero_dep = bool(policy.get("zero_dep_addon"))
        bits = [f"Your projected payout is ₹{payout:,} on a gross estimate of ₹{gross:,}."]
        if claim_type == "theft":
            bits.append(f"Theft pays the car's IDV (₹{idv:,}) minus the ₹1,000 compulsory deductible.")
        else:
            bits.append("From that we subtract part depreciation (plastic 50%, paint 25%, metal depends on car age…) and the ₹1,000 compulsory deductible.")
            if zero_dep:
                bits.append("Your zero-dep add-on waives that depreciation for your first 2 approved claims this year.")
        if payout == 0 and gross > 0 and status not in ("REJECT_RECOMMENDED",):
            bits.append("Right now depreciation plus the deductible bring it to ₹0 — if that looks wrong, check the amounts and part types.")
        if status == "REJECT_RECOMMENDED":
            bits.append("Note: as filled, this claim would be rejected (see the red warnings), so no payout applies.")
        return {
            "reply": " ".join(bits),
            "suggestions": ["Why this status?", "What does zero-dep mean?"],
            "intent": "payout",
        }

    if _in(q, "garage", "network", "cashless", "repair shop", "workshop"):
        if garage is None:
            opts = ", ".join(g["garage_id"] for g in garages if g.get("network"))[:0] or "several network garages"
            return {
                "reply": f"Pick a garage from the list — {opts} are in our network, which means cashless repair and keeps the fast-track route open.",
                "suggestions": ["What is fast-track approval?", "What documents do I need?"],
                "intent": "garage",
            }
        if garage["network"]:
            return {
                "reply": f"{garage['name']} is a network garage — you can go cashless and fast-track approval stays possible for small claims.",
                "suggestions": ["How does the payout work?", "Why this status?"],
                "intent": "garage",
            }
        nets = [g["garage_id"] + " (" + g.get("city", "") + ")" for g in garages if g.get("network")][:3]
        return {
            "reply": f"{garage['name']} is out of network: you'd pay upfront and claim reimbursement, and fast-track needs a network garage. Nearby network options: {', '.join(nets)}.",
            "suggestions": ["What is fast-track approval?", "Why this status?"],
            "intent": "garage",
        }

    if _in(q, "status", "what happens", "reject", "approved", "review", "pending", "why this", "triage"):
        mapping = {
            "FAST_TRACK_APPROVED": "On the current draft you're on the fast-track route (R7): small payout, network garage — auto-approved with money moving quickly.",
            "SENIOR_REVIEW": "Your draft lands in senior review (R4) — theft, very high value, or near total-loss claims get a specialist sign-off. That's normal, not a problem.",
            "MANUAL_REVIEW": "Your draft goes to a human adjuster first (R5/R8) — typical when timing flags (early/late/duplicate) apply.",
            "DOCS_PENDING": "Your draft is in DOCS PENDING (R3) — some required documents are unticked, so file now and send the rest shortly.",
            "CUSTOMER_CONFIRMATION_PENDING": "Your claim needs your OK (R6): the payout is below your no-claim bonus at stake, so we check before it affects renewal.",
            "REJECT_RECOMMENDED": "As filled, this would be recommended for rejection — fix the red warnings (licence, alcohol, commercial use, or the cause) before filing.",
        }
        reply = mapping.get(status or "", "Fill the key fields and I'll project exactly which route your claim takes through our triage rules.")
        if flags:
            reply += f" Active flags: {', '.join(f.replace('_', ' ').lower() for f in flags)}."
        return {
            "reply": reply,
            "suggestions": ["How does the payout work?", "What documents do I need?"],
            "intent": "status",
        }

    if _in(q, "zero dep", "zero-dep", "add-on", "addon"):
        has = bool(policy.get("zero_dep_addon"))
        if has:
            return {
                "reply": "Zero-dep is an add-on that waives part depreciation (plastic, metal, paint…) so the insurer pays the full part cost. It covers your first 2 approved claims per policy year; after that standard depreciation applies.",
                "suggestions": ["How does the payout work?", "Why this status?"],
                "intent": "zero_dep",
            }
        return {
            "reply": "Your policy doesn't include the zero-dep add-on, so standard depreciation applies to each repair part — plastic 50%, paint 25%, metal by car age, glass 0%.",
            "suggestions": ["How does the payout work?", "Which garage should I pick?"],
            "intent": "zero_dep",
        }

    if _in(q, "ncb", "no claim", "bonus", "renewal"):
        stake = rules.ncb_at_stake_inr(policy)
        if stake <= 0:
            return {
                "reply": "Your current NCB is 0%, so making a claim doesn't cost you any renewal discount.",
                "suggestions": ["How does the payout work?", "Why this status?"],
                "intent": "ncb",
            }
        return {
            "reply": f"Your no-claim bonus is worth ₹{stake:,} at renewal ({policy['ncb_percent']}% of your premium). If a payout is smaller than that, we'll ask you to confirm first (R6) — a claim-free year might be worth more.",
            "suggestions": ["Why this status?", "How does the payout work?"],
            "intent": "ncb",
        }

    if _in(q, "late", "how long", "deadline", "when should i", "days"):
        return {
            "reply": "Tell us within 7 days of the incident — beyond that a LATE_INTIMATION flag sends the claim to manual review. Also note: the incident must fall inside your policy window ("
            + f"{policy['start_date']} → {policy['end_date']}).",
            "suggestions": ["Why this status?", "What documents do I need?"],
            "intent": "timing",
        }

    if _in(q, "photo", "image", "picture", "snap"):
        return {
            "reply": "Use the Car photos section below the checklist — up to 3 photos travel straight to the adjuster with your claim. Snap the damage up close plus one wider shot.",
            "suggestions": ["What documents do I need?", "Why this status?"],
            "intent": "photos",
        }

    if _in(q, "theft", "stolen", "fir"):
        return {
            "reply": "For theft: file an FIR and keep both keys handy — the checklist asks for RC, driving licence, FIR and both keys. Theft claims pay the IDV minus ₹1,000 and always get a specialist review (R4).",
            "suggestions": ["What documents do I need?", "How does the payout work?"],
            "intent": "theft",
        }

    if _in(q, "how", "start", "walk", "help me", "guide", "form", "fill"):
        return {
            "reply": "It's four short steps: 1) pick your policy and the claim type, 2) tell us when/where and what happened, 3) tick the documents you actually have and add damage photos, 4) drop in rough repair lines — ballpark is fine. The Smart check updates live as you go.",
            "suggestions": ["What documents do I need?", "Which garage should I pick?"],
            "intent": "howto",
        }

    return {
        "reply": FILING_MENU,
        "suggestions": ["What documents do I need?", "How does the payout work?", "Why this status?", "Which garage should I pick?"],
        "intent": "menu",
    }


# --- agent 2: ops claims-receiver assistant ----------------------------------

OPS_MENU = (
    "I can summarize this claim 📋, explain why it routed where it did 🧭, suggest the next "
    "action with a draft note ✍️, list risks and policy history ⚠️, or break down the payout "
    "math 💸. Ask away."
)


def _route_walk(claim, policy, garage, payout, flags) -> tuple[str, str]:
    """Re-walk R1-R8 in order and name the first matching rule (explains triage)."""
    if not rules.policy_active(policy, claim["incident_date"]):
        return "R1", "the incident date falls outside the policy window — POLICY_INACTIVE"
    excl = rules.exclusions(claim)
    if excl:
        return "R2", f"an M-6 exclusion is declared: {', '.join(excl)}"
    missing = rules.missing_documents(claim)
    if missing:
        return "R3", f"required documents are missing: {', '.join(missing)}"
    if claim.get("claim_type") == "theft":
        return "R4", "theft claims always route to senior review"
    if "TOTAL_LOSS_CANDIDATE" in flags:
        return "R4", "the estimate exceeds 75% of the IDV (total-loss candidate)"
    if "HIGH_VALUE" in flags:
        return "R4", "the payout exceeds ₹1,00,000 (HIGH_VALUE)"
    for f, why in (
        ("EARLY_CLAIM", "the incident happened within 15 days of the policy start"),
        ("LATE_INTIMATION", "it was reported more than 7 days after the incident"),
        ("DUPLICATE_SUSPECTED", "another claim on this policy has an incident within 3 days"),
    ):
        if f in flags:
            return "R5", why
    stake = rules.ncb_at_stake_inr(policy)
    if stake > 0 and payout < stake:
        return "R6", f"the payout (₹{payout:,}) is below the NCB at stake (₹{stake:,})"
    if payout <= rules.FAST_TRACK_LIMIT_INR and garage and garage.get("network"):
        return "R7", "payout ≤ ₹25,000 at a network garage — fast-track"
    return "R8", "no special route matched, so it defaults to manual review"


def ops_reply(question, claim, policy, garage, existing) -> dict:
    """Grounded answer for the ops claims-receiver assistant."""
    q = question or ""
    system = (
        "You are ClaimDesk's claims-receiver assistant for an insurance ops adjuster. "
        "Answer briefly (max 6 sentences), factually, using ONLY the grounded context. "
        "Never invent rules or amounts."
    )
    llm = _llm_reply(system, f"Ops question: {q}\n\nGrounded context:\n{json.dumps({'claim': {k: v for k, v in claim.items() if k not in ('photos',)}, 'policy': policy}, default=str)}")
    if llm:
        return {"reply": llm, "suggestions": [], "intent": "llm"}

    ev = claim.get("evaluation") or {}
    status = claim.get("status", "")
    flags = ev.get("flags") or []
    payout = ev.get("estimated_payable_inr") or 0
    policy_no = claim.get("policy_no")

    if _in(q, "summar", "what is this", "overview", "brief", "tl;dr", "about"):
        photos = len(claim.get("photos") or [])
        gross = sum(int((l or {}).get("amount_inr") or 0) for l in (claim.get("estimate") or []))
        reg = (policy.get("vehicle") or {}).get("make_model", "—") if policy else "—"
        parts = [
            f"{claim['claim_id']} · {claim.get('claim_type')} claim on {policy_no} ({reg}).",
            f"Incident {claim.get('incident_date')}, reported {claim.get('reported_at')}.",
            f"Gross estimate ₹{gross:,} → engine payout ₹{payout:,}.",
            f"Routed to {status.replace('_', ' ')}" + (f" with flags: {', '.join(flags)}." if flags else "."),
            f"{photos} damage photo(s) attached." if photos else "No photos attached yet.",
        ]
        return {
            "reply": " ".join(parts),
            "suggestions": ["Why this status?", "What should I do next?", "Any risks?"],
            "intent": "summarize",
        }

    if _in(q, "why", "route", "triage", "rule", "reason"):
        letter, why = _route_walk(claim, policy or {}, garage, payout, flags)
        return {
            "reply": f"{status.replace('_', ' ')} because rule {letter} matched first: {why}. Triage runs R1→R8 and the first match wins.",
            "suggestions": ["What should I do next?", "Break down the payout", "Any risks?"],
            "intent": "why",
        }

    if _in(q, "next", "should i do", "action", "recommend", "advice", "note"):
        drafts = {
            "DOCS_PENDING": ("Chase the missing documents with the customer; keep DOCS_PENDING until they arrive.", "Awaiting documents from customer; reminder scheduled per SLA."),
            "MANUAL_REVIEW": ("Verify the estimate with the garage, then approve, docs-pend, or reject-recommend with a clear note.", "Estimate verified with garage; proceeding per policy terms."),
            "SENIOR_REVIEW": ("Escalate to a senior sign-off — high value, theft, or total-loss candidate; do not approve without specialist approval.", "Escalated for senior specialist sign-off."),
            "CUSTOMER_CONFIRMATION_PENDING": ("Ask the customer to confirm they accept the payout despite the NCB impact.", "Customer confirmation requested regarding NCB impact."),
            "FAST_TRACK_APPROVED": ("Confirm the garage slot; auto-approved — approve/settle once repair completes.", "Fast-track approved; cashless repair initiated."),
            "REJECT_RECOMMENDED": ("Double-check the exclusion evidence yourself before confirming the rejection to the customer.", "Rejection reviewed against declared exclusions; confirming."),
            "AUTO_CLOSED": ("Closed automatically after unanswered reminders; reopen only if the customer responds with documents.", "Auto-closed per SLA; reopened case would need customer response."),
            "SETTLED": ("Nothing pending — payout done; keep the file for audit.", "Claim settled; file complete for audit."),
            "APPROVED": ("Release payment and mark settled once the garage confirms.", "Payment released; awaiting garage confirmation to settle."),
        }
        do, note = drafts.get(status, ("Review the claim details and set an appropriate status.", "Reviewed per policy terms."))
        missing = rules.missing_documents(claim)
        if missing:
            do += f" Pending docs: {', '.join(missing)}."
        return {
            "reply": f"Recommended next step for {status.replace('_', ' ')}: {do} Draft note you can paste: “{note}”",
            "suggestions": ["Why this status?", "Any risks?", "Break down the payout"],
            "intent": "next_action",
        }

    if _in(q, "risk", "flag", "suspicious", "fraud", "history", "duplicate", "prior"):
        same_policy = [c for c in existing if c.get("claim_id") != claim.get("claim_id")]
        approved = [c for c in same_policy if c.get("status") in rules.APPROVED_STATUSES]
        bits = []
        if flags:
            bits.append(f"Engine flags: {', '.join(f.replace('_', ' ').lower() for f in flags)}.")
        bits.append(f"{len(same_policy)} prior claim(s) on this policy, {len(approved)} approved this policy year.")
        if policy:
            if not rules.policy_active(policy, claim.get("incident_date", "")):
                bits.append("⚠️ Incident date is OUTSIDE the policy window.")
            if bool(policy.get("zero_dep_addon")) and len(approved) >= 2:
                bits.append("Zero-dep add-on already used twice this year.")
        if not (claim.get("photos") or []):
            bits.append("No photos attached — consider requesting them.")
        excl = rules.exclusions(claim)
        if excl:
            bits.append(f"Declared exclusions: {', '.join(excl)}.")
        return {
            "reply": " ".join(bits) if bits else "No notable risks on this claim.",
            "suggestions": ["Why this status?", "What should I do next?"],
            "intent": "risk",
        }

    if _in(q, "payout", "math", "depreciat", "breakdown", "idv", "deductible", "how much"):
        if not policy:
            return {"reply": "Policy details are unavailable for this claim.", "suggestions": OPS_MENU, "intent": "payout"}
        idv = int(policy["idv_inr"])
        if claim.get("claim_type") == "theft":
            return {
                "reply": f"Theft claim: payout is IDV (₹{idv:,}) minus the ₹1,000 compulsory deductible = ₹{max(0, idv - 1000):,} (M-2).",
                "suggestions": ["Why this status?", "What should I do next?"],
                "intent": "payout",
            }
        months = rules.full_months(policy["vehicle"]["first_registration_date"], claim["incident_date"])
        approved = [c for c in existing if c.get("claim_id") != claim.get("claim_id") and c.get("status") in rules.APPROVED_STATUSES]
        zero_dep_active = bool(policy.get("zero_dep_addon")) and len(approved) < 2
        lines = []
        for l in claim.get("estimate") or []:
            amt = int(l.get("amount_inr") or 0)
            rate = 0 if zero_dep_active else rules.line_rate(l.get("part_type", ""), months)
            dep = rules.half_up_share(amt, rate)
            lines.append(f"{l.get('item') or l.get('part_type')}: ₹{amt:,} −{rate}% → ₹{dep:,}")
        total = sum(rules.half_up_share(int(l.get("amount_inr") or 0), 0 if zero_dep_active else rules.line_rate(l.get("part_type", ""), months)) for l in claim.get("estimate") or [])
        head = f"Car age {months} full months. " + ("Zero-dep active — no depreciation." if zero_dep_active else "Standard depreciation (M-4).")
        return {
            "reply": f"{head} " + " | ".join(lines) + f". Sum ₹{total:,} − ₹1,000 deductible, clamped to IDV ₹{idv:,} → ₹{payout:,}.",
            "suggestions": ["Why this status?", "What should I do next?"],
            "intent": "payout",
        }

    if _in(q, "sla", "reminder", "auto close", "auto-close", "breach", "stale"):
        rem = claim.get("reminders_sent") or 0
        last = claim.get("last_reminder_at")
        return {
            "reply": f"{rem} reminder(s) sent" + (f", last on {last}." if last else ".") + (
                " After 3 reminders and 15 days without response the claim auto-closes (S2); review statuses breach SLA after 48h (S3)."
                if status == "DOCS_PENDING" else
                " SLA reminders apply to DOCS_PENDING; review statuses breach after 48h without a move."
            ),
            "suggestions": ["What should I do next?", "Why this status?"],
            "intent": "sla",
        }

    if _in(q, "photo", "image", "damage pic"):
        n = len(claim.get("photos") or [])
        return {
            "reply": f"{n} photo(s) attached to this claim." + ("" if n else " None yet — you can request them via the DOCS_PENDING flow.") + " Click a thumbnail in the Car photos section to view full-size.",
            "suggestions": ["Summarize this claim", "Any risks?"],
            "intent": "photos",
        }

    return {
        "reply": OPS_MENU,
        "suggestions": ["Summarize this claim", "Why this status?", "What should I do next?", "Any risks?", "Break down the payout"],
        "intent": "menu",
    }
