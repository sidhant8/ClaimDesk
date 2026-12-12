# Architecture — ClaimDesk

Three processes, one shared database. Built for the ACKO Buildathon; rules come
from the official kit (`docs/local/2-student-kit/02-rules.docx`).

```
ClaimDesk1/
├── server/                     Process 1 — FastAPI, port 8000
│   ├── main.py                 HTTP app: judge endpoints + app endpoints, CORS
│   ├── db.py                   SQLite (claimdesk.db): schema, seed, reset
│   ├── rules.py                Level 2 engine: payout, flags, triage R1–R8, SLA S1–S3
│   └── requirements.txt
├── apps/
│   ├── customer/               Process 2 — React+TS+Vite, port 3000
│   └── ops/                    Process 3 — React+TS+Vite, port 3001
├── docs/local/                 Official kit (read-only, gitignored)
└── claimdesk.db                SQLite file (created by db.py, gitignored)
```

## Ports

| Process | Port | Tech |
|---|---|---|
| Backend API | 8000 | FastAPI + uvicorn |
| Customer app | 3000 | React + TypeScript + Vite (`strictPort`) |
| Ops app | 3001 | React + TypeScript + Vite (`strictPort`) |

## Data flow

```
customer :3000 ──file claim──▶ POST /api/claims ──▶ rules engine ──▶ SQLite
                                                                    ▲        │
ops :3001 ──queue/detail/update──▶ GET·POST app endpoints ─────────┘        │
        └──update status/note──▶ audit_log + notifications outbox ──────────▶│
                                                                            ▼
customer :3000 ──track claim──▶ GET app endpoint ◀── reads same SQLite rows
judge script ──reset/file/sla──▶ /api/admin/*, /api/claims (Part C contract)
```

- **One DB, two doorways.** Customer filing uses the judge endpoint
  `POST /api/claims` itself, so anything a customer files is instantly visible
  to ops (same rows). Ops updates write status + `status_updated_at` + an
  `audit_log` row, which the customer tracking view reads, so ops updates are
  instantly visible to the customer.
- **Rules engine (`rules.py`, plain Python).** Implement Part A (payout),
  Part B (documents, flags, triage R1–R8, notifications, SLA S1–S3) exactly as
  written in the kit. No external rule packages.
- **Notifications** are rows in an outbox table (B4 templates); nothing is sent
  for `REJECT_RECOMMENDED` until a human confirms.

## SQLite tables

- `policies` — loaded from `policies.json` (12 rows)
- `garages` — loaded from `garages.json` (11 rows)
- `claims` — loaded from `seed_claims.json` (13 rows); customer filings append
- `notifications` — outbox (claim_id, template, payload, created_at)
- `audit_log` — ops actions (claim_id, actor, action, note, created_at)

`POST /api/admin/reset` drops and reseeds all five tables to exactly the kit
JSONs (0 notifications, 0 audit rows).

## API surface

Judge contract (Part C — names are frozen):
- `POST /api/admin/reset` → `{ok}`
- `POST /api/claims` → `{claim_id, status, flags, estimated_payable_inr, missing_documents, notifications}`
- `POST /api/admin/run-sla` `{"now": "2026-12-12T18:00:00"}` → `{actions: [{claim_id, action}]}`

App-only additions (additive, may evolve):
- `GET /health`
- `GET /api/claims`, `GET /api/claims/{id}` (queue + detail incl. audit trail, notifications)
- `GET /api/policies`, `GET /api/garages` (form dropdowns)
- `POST /api/claims/{id}/updates` `{new_status, note, actor}` (audited ops update)

## Conventions

- Timestamps: naive IST strings, no timezone suffix (`2026-12-12T18:00:00`).
- CORS: backend allows origins `http://localhost:3000` and `http://localhost:3001`.
- Money: integers, INR, rounded to the nearest rupee.
- Level 1 uses the document checklist only; uploads and login are deferred.
  Level 3 requires PO approval (see `REQUIREMENTS.md`).
