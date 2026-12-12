# Agent guidelines — ClaimDesk (ACKO Buildathon)

ClaimDesk lets a policyholder file and track car-insurance claims, and gives the
claims team an ops app to filter the queue, inspect claims, update status, and
add notes with an audit trail. A claim filed by the customer must appear in ops;
an ops update must appear in customer tracking.

## Sources of truth (read-only — never edit or move)

- `docs/local/2-Rules-and-API-Contract.pdf` and `docs/local/2-student-kit/02-rules.docx`
  — Part A policy rules (M1–M9), Part B ops playbook (B1 documents, B2 flags,
  B3 triage R1–R8, B4 notifications, B5 SLA S1–S3), Part C API contract.
- `docs/local/2-student-kit/data/*.json` — policies (12), garages (11),
  seed_claims (13), practice_claims, practice_expected (7).
- `docs/local/2-student-kit/check_practice.py` — practice grader.
- `docs/local/` is gitignored. Load its JSONs in place; do not copy-edit them.

## Working rules

1. Stack is fixed: two React + TypeScript + Vite apps (customer :3000, ops :3001),
   one FastAPI backend (:8000), one shared SQLite database.
2. Work exactly one task at a time, in `TASKS.md` order. Mark a checkbox `[x]`
   only after that task's verification step passes.
3. Verify every task before moving on. Report the exact commands and results.
4. Never rename the Part C contract fields or endpoints:
   `POST /api/admin/reset`, `POST /api/claims`, `POST /api/admin/run-sla`.
   Anything the UIs need is an additive endpoint.
5. Do not hard-code practice-claim answers; the judges run hidden claims, so the
   rules engine must generalize from `02-rules.docx`.
6. All timestamps are naive IST strings with no timezone suffix.
7. When a task is done, summarize: files changed, commands run, verification results.
8. Level 3 is gated behind explicit product-owner approval (see `REQUIREMENTS.md`).
   Do not start any Level 3 work.
9. Treat `docs/local/**` as immutable reference material.
