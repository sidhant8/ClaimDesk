# Requirements — ClaimDesk (ACKO Buildathon)

Treat today as 12 Dec 2026. All money is INR. All timestamps are naive IST
strings (no timezone suffix). Source of truth: `docs/local/2-Rules-and-API-Contract.pdf`
and `docs/local/2-student-kit/02-rules.docx`.

## Level 1 — customer flow, ops flow, shared data (document checklist only)

- **L1.1 Customer filing.** On :3000 a policyholder can file a claim: select
  policy, claim type (accident / theft / flood / glass), incident date,
  reported_at, garage, declarations (valid licence, alcohol, commercial use,
  cause), description, per-claim-type document checklist (B1), and estimate
  lines (item, part_type, amount_inr).
- **L1.2 Persistence + cross-visibility (filing).** Filing goes through
  `POST /api/claims` into the shared SQLite DB; the new claim appears in the ops
  queue on :3001 without any extra sync step.
- **L1.3 Ops queue.** On :3001 the team sees all claims with filters (status,
  claim type, flag, text search) and can open a claim detail view.
- **L1.4 Audited ops updates.** Ops can change status with a note and actor;
  every update appends an `audit_log` row and the trail is visible in the detail
  view.
- **L1.5 Customer tracking + cross-visibility (updates).** On :3000 a
  policyholder can look up a claim by id (no login) and see current status,
  next action, payout, and a timeline; ops status changes and notes appear here.
- **L1.6 Judge endpoints exist.** The three Part C endpoints are reachable on
  :8000 and `POST /api/admin/reset` restores exactly the seed data
  (13 claims from `seed_claims.json`).
- **L1.7 Deferred by decision:** real file uploads and a new login system are
  out of scope. Documents are checklist entries only.
- **L1.8 Format rules.** Contract responses use the exact Part C field names;
  reset leaves no leftover notifications or audit rows.

## Level 2 — rules engine in plain Python (official kit rules)

- **L2.1 Official payout (M2–M5, M9).** Per-line depreciation (plastic 50%,
  fibreglass 30%, glass 0%, paint 25%, labour 0%; metal by car age in full
  months from first registration to incident, a month counts only when the day
  of month is reached: ≤6 → 0%, 7–12 → 5%, 13–24 → 10%, 25–36 → 15%, 37–48 →
  25%, 49–60 → 35%, >60 → 40%). Zero-dep add-on waives depreciation for the
  first 2 approved claims in the policy year (FAST_TRACK_APPROVED, APPROVED,
  SETTLED count as approved; from the 3rd, M-4 applies). Subtract the ₹1,000
  compulsory deductible; clamp to [0, IDV]; round to the nearest rupee. Theft
  payout = IDV − ₹1,000.
- **L2.2 Flags (B2) computed on every new claim:** EARLY_CLAIM, LATE_INTIMATION,
  DUPLICATE_SUSPECTED, TOTAL_LOSS_CANDIDATE, HIGH_VALUE, ZERO_DEP_EXHAUSTED,
  NCB_ADVISORY (set via R6).
- **L2.3 Triage (B3).** R1–R8 evaluated in order, first match wins: R1 policy
  inactive → REJECT_RECOMMENDED + POLICY_INACTIVE + payout 0; R2 exclusion →
  REJECT_RECOMMENDED + EXCLUSION + payout 0; R3 missing document → DOCS_PENDING
  with the exact missing list; R4 theft / total-loss candidate / high value →
  SENIOR_REVIEW; R5 early / late / duplicate → MANUAL_REVIEW; R6 NCB at stake >
  payout > 0 → CUSTOMER_CONFIRMATION_PENDING + NCB_ADVISORY; R7 payout ≤ ₹25,000
  and network garage → FAST_TRACK_APPROVED; R8 else MANUAL_REVIEW.
- **L2.4 Notification outbox (B4)** written on filing: ACK for any new claim;
  DOCS_MISSING (with list) for DOCS_PENDING; APPROVED (with amount) for
  FAST_TRACK_APPROVED; NCB_ADVISORY (with payout and NCB at stake) for
  CUSTOMER_CONFIRMATION_PENDING. No automatic message for REJECT_RECOMMENDED.
- **L2.5 Contract response.** `POST /api/claims` returns exactly
  `{claim_id, status, flags, estimated_payable_inr, missing_documents,
  notifications}`.
- **L2.6 SLA job (B5).** `POST /api/admin/run-sla` with `{"now": ...}`
  implements S1 (DOCS_PENDING, <3 reminders, ≥72h since last reminder or
  status_updated_at → REMINDER_SENT), S2 (DOCS_PENDING, 3 sent, ≥15 days since
  status_updated_at → AUTO_CLOSED), S3 (MANUAL_REVIEW or SENIOR_REVIEW, >48h
  since status_updated_at → SLA_BREACH to ops lead); returns `{"actions": [...]}`.
- **L2.7 Practice checker.** `python3 check_practice.py http://localhost:8000`
  passes 7/7 against `practice_expected.json`. No hard-coded answers; checker
  tolerance is ±₹1 on money and order-insensitive on flags / missing_documents.

## Level 3 — approval gate

Not in scope for the current build. Any Level 3 work (real uploads, login,
anything beyond the kit's Levels 1–2) requires explicit product-owner approval
**before** any code, schema, or doc change. Without that approval, agents must
refuse Level 3 tasks and point to this section.
