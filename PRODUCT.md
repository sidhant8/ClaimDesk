# Product note: ClaimDesk (one page)

**Name:** Sidhant Munjral — ClaimDesk (ACKO Buildathon)

## 1. Who I'm building for

Two people in two very different moments.

- **Priya, the customer:** her windshield just cracked and her stomach is in a knot. She is on her phone in a parking lot, sure that "insurance claim" means forms, hold music, and a week of not knowing anything. She wants to feel the claim is already moving within two minutes of deciding to file — and she has questions no form answers ("what documents do I need?", "why is my payout ₹0?").
- **Ravi, the ops adjuster:** 13+ claims on his desk after a weekend, each in a different queue status. He is in triage mode — he doesn't want to read every claim, he wants the system to have sorted, flagged, and estimated already, and he wants to know *why* each claim routed where it did before he touches it.

## 2. My bet

Claims feel bad because of **silence** and **black boxes**. ClaimDesk's bet: the moment a claim is filed, the rules engine (M1–M9, B1–B4, R1–R8) gives it a status, a payout estimate, and a "what happens next" line — and **two AI assistants, grounded in that same engine, remove the black box on both sides**:

- The customer's **filing assistant** watches the form as it's filled: it names the exact unticked documents, explains the payout math (depreciation bands, ₹1,000 deductible, zero-dep), warns before an out-of-network garage or a rejected-exclusion cause gets submitted, and answers in plain words with one-tap follow-ups.
- The ops **claims-receiver assistant** summarizes any claim in one line, re-walks the triage and names the winning rule ("FAST TRACK APPROVED because R7 matched first: payout ≤ ₹25,000 at a network garage"), lists risks and policy history, breaks the payout down line-by-line, and drafts the audit note.

You see the bet in four places: the live **Smart check** panel while filing, the **photo upload** that travels straight to the adjuster, the ops detail view beside the update form, and the **journey timeline** where every ops action lands as a human-readable event on the customer's tracking page. No silence, no black box: the customer is told *why*, not just *what*.

## 3. My two screens

**Customer (bright, consumer green):**

```
+------------------------------------------+
| Claim it in minutes. Not days.           |
| [car + shield illustration]  [🤖 chat]   |
| Start my claim — it's free ->            |
+------------------------------------------+
| Form: policy ▾  type chips  dates        |
| Checklist: ☐ RC ☐ licence ☐ estimate ... |  <- customer ticks what they HAVE
| 📸 Car photos (up to 3, resized)         |
| ✨ Smart check: "⛔ mechanical breakdown  |
|    is not covered (M-6)" / "✅ on track: |
|    fast-track, ₹4,000 projected"         |
+------------------------------------------+
| Journey: received -> reminder -> approved|
+------------------------------------------+
```

**Ops (dark workstation navy):**

```
+------------------------------------------+
| CLAIMS QUEUE    13 of 13 claims          |
| [search][status][type][flag]             |
| CL-0104 | glass | FAST TRACK | ₹10,000   |
+------------------------------------------+
| detail: declarations, docs, estimate,    |
| 📷 photos, triage flags                  |
| [update status + note + actor]           |
| audit trail + notifications outbox       |
| 🤖 Copilot: "R7 matched first: payout    |
| ≤ ₹25,000 at a network garage"           |
+------------------------------------------+
```

The single most important thing: customer = the **payout + next-action answer, explained**; ops = the **audited one-form update, advised**.

## 4. My assumptions

- **Zero-dep (M-5):** "approved claims" means statuses FAST_TRACK_APPROVED / APPROVED / SETTLED inside the current policy year, counted from stored claims at filing time; ops moving a claim into an approved status later does not retroactively re-triage older claims.
- **Duplicates (B2):** the ±3-day window compares incident calendar dates against every same-policy claim not REJECTED/AUTO_CLOSED, including seed claims.
- **R6 NCB advisory:** compares the depreciated payout (not gross) with the NCB at stake; strict `<` means payout equal to stake still fast-tracks.
- **SLA (B5):** reminders never touch `status_updated_at`, so the 15-day auto-close clock can't be pushed forward; breach alerts are raised once per review stint, making repeated runs idempotent.
- **Seed claims** carry no stored evaluation (they were seeded, not filed) — the ops assistant re-evaluates them live with the real engine, so its explanations stay grounded on every claim, hidden ones included.
- **Photos and AI assistants** are additive (product-owner approved): they touch no Part C contract field, and `POST /api/admin/reset` restores the exact seed state (photos included) — the judge surface behaves as the kit defines it.
