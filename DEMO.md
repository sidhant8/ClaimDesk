# ClaimDesk demo — file → ops → update → track → reset → 7/7

Every command below is copy-pasteable and reproducible from a fresh reset.
UI equivalents are noted for the demo stage. Assumes the three processes from
the README are running (API :8000, customer :3000, ops :3001).

## 1. Reset to the seed

```bash
curl -X POST http://localhost:8000/api/admin/reset; echo
```

Expected: `{"ok":true}` — ops queue shows exactly **13 claims** (all tagged
`seed`), outbox and audit empty.

## 2. File a claim (customer)

Open **http://localhost:3000** and file:

| Field | Value |
|---|---|
| Policy | MP-1001 — Arjun — Hyundai i20 |
| Claim type | glass |
| Garage | G-01 — network (cashless) |
| Incident date | 2026-12-10 |
| Description | "Windshield cracked in hailstorm" |
| Declarations | licence ✓, alcohol ☐, commercial ☐, cause collision |
| Documents | RC ✓, PHOTOS ✓, REPAIR_ESTIMATE ✓ (the glass checklist) |
| Estimate | `Windshield / glass / 5000` |

Expected confirmation: **CL-0117**, badge **FAST TRACK APPROVED**, payout
banner **₹4,000** (glass has 0% depreciation, minus the ₹1,000 deductible),
notifications ACK → APPROVED.

Or the same thing by API:

```bash
curl -s -X POST http://localhost:8000/api/claims -H 'Content-Type: application/json' -d '{
  "policy_no": "MP-1001",
  "claim_type": "glass",
  "incident_date": "2026-12-10",
  "reported_at": "2026-12-10T18:00:00",
  "garage_id": "G-01",
  "description": "Windshield cracked in hailstorm",
  "declarations": {"driver_had_valid_licence": true, "alcohol_involved": false, "commercial_use": false, "cause": "collision"},
  "documents_submitted": ["RC", "PHOTOS", "REPAIR_ESTIMATE"],
  "estimate": [{"item": "Windshield", "part_type": "glass", "amount_inr": 5000}]
}'; echo
```

## 3. Ops sees it (cross-visibility ①)

Open **http://localhost:3001**, search `CL-0117` → the claim is there, tagged
**customer**, status FAST TRACK APPROVED, flags column empty, payout ₹4,000.

## 4. Audited update (ops)

On the CL-0117 detail page: status **MANUAL REVIEW**, note
`Estimate verifying with garage`, actor `adjuster-ravi` → **Apply**.

Expected: confirmation line, **Status timeline** gains the note, **Audit
trail** shows `STATUS UPDATED · adjuster-ravi`. (No customer notification for
MANUAL_REVIEW — the kit's B4 only notifies for docs-missing, fast-track and
NCB-advisory outcomes.)

By API:

```bash
curl -s -X POST http://localhost:8000/api/claims/CL-0117/updates \
  -H 'Content-Type: application/json' \
  -d '{"new_status": "MANUAL_REVIEW", "note": "Estimate verifying with garage", "actor": "adjuster-ravi"}'; echo
```

## 5. Customer sees the update (cross-visibility ②)

Open **http://localhost:3000/#/track/CL-0117** (or use the track form).
Expected: badge **MANUAL REVIEW**, journey shows
`Status: FAST TRACK APPROVED → MANUAL REVIEW` with
*"Estimate verifying with garage" — Claims team*.

## 6. Reset + practice checker

```bash
curl -X POST http://localhost:8000/api/admin/reset; echo
python3 docs/local/2-student-kit/check_practice.py http://localhost:8000
```

Expected: `PRACTICE: 7/7 claims match` — the queue is back to 13 seed claims
and CL-0117 is gone.

## Bonus: SLA job

```bash
curl -X POST http://localhost:8000/api/admin/reset   # fresh seed (the checker above already ran the SLA job)
curl -s -X POST http://localhost:8000/api/admin/run-sla \
  -H 'Content-Type: application/json' \
  -d '{"now":"2026-12-12T18:00:00"}'; echo
```

Expected on the fresh seed: exactly three actions — `CL-0111 REMINDER_SENT`,
`CL-0113 AUTO_CLOSED`, `CL-0115 SLA_BREACH`. Re-run the same command:
`{"actions":[]}` (idempotent). Reset again afterwards.
