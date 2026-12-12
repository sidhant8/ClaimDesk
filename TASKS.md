# Tasks — ClaimDesk

Work top to bottom, one task at a time. Mark `[x]` only after the verification
step passes. Commands assume repo root.

## 1. Scaffold three processes
- [x] Create monorepo: `server/` (FastAPI), `apps/customer` (Vite react-ts), `apps/ops` (Vite react-ts).
- [x] Pin ports: customer 3000, ops 3001 (`server.port` + `strictPort` in each `vite.config.ts`).
- [x] FastAPI app with `GET /health` → `{"status":"ok"}` and CORS for :3000/:3001.
- [x] Install deps (npm install ×2; venv + `fastapi`, `uvicorn`).
- **Verify:** run all three processes; `curl localhost:8000/health` returns JSON;
  both dev servers serve HTML on 3000/3001; CORS preflight from each app origin
  passes; each app's page fetches `/health` and shows "connected".

## 2. SQLite seed/reset
- [x] `server/db.py`: schema (policies, garages, claims, notifications, audit_log); load kit JSONs from `docs/local/2-student-kit/data/`.
- [x] `POST /api/admin/reset` wipes and reseeds all tables exactly from the JSONs.
- **Verify:** reset → `sqlite3` counts: 13 claims, 12 policies, 11 garages, 0 notifications, 0 audit rows; `CL-0101` fields match `seed_claims.json`; reset twice → identical counts.

## 3. Customer filing
- [x] Form on :3000: policy, claim type, incident date, reported_at, garage, declarations, description, B1 document checklist, estimate lines (item, part_type, amount).
- [x] Submit → `POST /api/claims`; confirmation screen shows returned status/flags/payout/missing docs.
- **Verify:** file a claim in the UI → claim_id shown; same payload via `curl` returns a contract-shaped response; row exists in SQLite; claim appears in ops queue (cross-visibility ①).

## 4. Ops queue and audited updates
- [x] Queue on :3001: table with filters (status, claim type, flag, search) + detail view.
- [x] `POST /api/claims/{id}/updates` `{new_status, note, actor}`: updates status + `status_updated_at`, writes `audit_log` row, writes B4 outbox rows where applicable.
- **Verify:** after reset ops lists 13 claims; update one → audit row +1 with correct actor/note/timestamp; note visible in detail timeline.

## 5. Customer tracking
- [ ] Track page on :3000: lookup by claim_id; shows status, next action, payout, timeline (audit + notifications).
- **Verify:** ops update on :3001 → visible on :3000 track view (cross-visibility ②); unknown id → not-found state; seed `CL-0101` renders as SETTLED.

## 6. Level 2 rules and judge API
- [ ] `server/rules.py`: payout (M2–M5, M9: per-line depreciation, metal-by-age in full months with day-reached rule, zero-dep first-2-approved, ₹1,000 deductible, clamp [0, IDV], theft = IDV − 1000), B2 flags, triage R1–R8 first-match-wins, B4 outbox on filing.
- [ ] Wire into `POST /api/claims` with exact contract fields.
- **Verify:** `python3 check_practice.py http://localhost:8000` → 7/7 PASS; spot-check metal bracket boundaries (months 6/7, 12/13, 24/25, 36/37, 48/49, 60/61), 3rd zero-dep claim, duplicate within 3 days, NCB-advisory case.

## 7. SLA job and practice checker
- [ ] `POST /api/admin/run-sla` `{"now": ...}`: S1 reminders, S2 auto-close, S3 breach per B5.
- **Verify:** run-sla at `now=2026-12-12T18:00:00` on seed → hand-check each action against S1–S3; edge-time tests (71h59m vs 72h, day 14 vs 15, 48h01m); re-run at same `now` → no duplicate reminders.

## 8. README and demo
- [ ] Root README: run all three processes from clean state, ports, reset + checker commands.
- [ ] Fill kit templates `product-note.docx`, `decision-log.docx` (decisions: no login, checklist-only L1, rounding mode, SLA repeat behavior).
- [ ] Demo script: file → ops → update → track → reset → 7/7.
- **Verify:** clean clone (delete `.db`, fresh installs), follow README verbatim → three processes up, checker 7/7, demo flow reproducible.
