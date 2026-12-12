# ClaimDesk

ClaimDesk helps customers file and track car insurance claims and gives claims
teams a dashboard to manage their queue, with automated triage, payout
estimates, and status updates.

One FastAPI backend, one shared SQLite database, two React front-ends:

| Process  | Port | What it does |
|----------|------|--------------|
| API      | 8000 | Rules engine (M1–M9, B1–B4, R1–R8), SLA job (S1–S3), judge endpoints |
| Customer | 3000 | File a claim (guided checklist), track it as a journey |
| Ops      | 3001 | Claims queue with filters, audited status updates, audit trail, outbox |

## Prerequisites

- Python 3.12+ (`python3 --version`)
- Node 18+ (`node --version`)
- The official buildathon kit (policies / garages / claims JSONs + practice
  checker) placed at **`docs/local/2-student-kit/`** — this folder is
  gitignored and is not part of the repo. The backend reads its seed data from
  `docs/local/2-student-kit/data/` and refuses to start without it.

## Run from a clean state

From the repo root:

```bash
# 0) put the student kit in place (adjust the source path to your kit)
mkdir -p docs/local
cp -R /path/to/2-student-kit docs/local/

# 1) backend — fresh virtualenv, port 8000
python3 -m venv .venv
.venv/bin/pip install fastapi uvicorn
cd server && ../.venv/bin/uvicorn main:app --host 127.0.0.1 --port 8000

# 2) customer app — port 3000 (new terminal)
cd apps/customer && npm install && npm run dev

# 3) ops app — port 3001 (new terminal)
cd apps/ops && npm install && npm run dev
```

Open http://localhost:3000 (customer) and http://localhost:3001 (ops). The
backend seeds `server/claimdesk.db` on first boot (13 claims, 12 policies,
11 garages) and leaves existing data untouched on later boots — delete
`server/claimdesk.db` if you want a from-scratch database.

## Reset, SLA, and the practice checker

```bash
# wipe + reseed every table exactly from the kit JSONs
curl -X POST http://localhost:8000/api/admin/reset

# run the SLA job as of a naive-IST timestamp
curl -X POST http://localhost:8000/api/admin/run-sla \
  -H 'Content-Type: application/json' \
  -d '{"now":"2026-12-12T18:00:00"}'

# official practice checker (7 seeded practice claims must all match)
python3 docs/local/2-student-kit/check_practice.py http://localhost:8000
```

## API surface

Judge contract (frozen field names, naive IST timestamps, no timezone suffix):

- `POST /api/admin/reset` — wipe + reseed
- `POST /api/claims` — file a claim; returns `claim_id, status, flags,
  estimated_payable_inr, missing_documents, notifications`
- `POST /api/admin/run-sla` — body `{"now": "YYYY-MM-DDTHH:MM:SS"}`; returns
  `{"actions": [{"claim_id", "action"}]}` with `REMINDER_SENT`, `AUTO_CLOSED`,
  `SLA_BREACH`

Additive endpoints the UIs use:

- `GET /health`
- `GET /api/claims` (queue) · `GET /api/claims/{id}` (detail + timelines + outbox + photos)
- `POST /api/claims/{id}/updates` — `{new_status, note, actor}`; audited
- `POST /api/claims/{id}/images` — base64 car photo (max 3 per claim) ·
  `GET /api/claims/{id}/images`
- `POST /api/claims/preview` — dry-run of the filing engine for the form's
  live smart check (returns the projected evaluation + per-field
  recommendations; persists nothing)
- `POST /api/assistant/filing` — customer filing assistant (grounded chat; set
  `CLAIMDESK_LLM_KEY`/`OPENAI_API_KEY` for the optional LLM refinement, always
  falls back to the built-in heuristic brain)
- `POST /api/assistant/ops` — ops claims-receiver assistant (summarize, route
  explanation R1–R8, next action + draft note, risks, payout math)
- `GET /api/policies` · `GET /api/garages`

## Layout

```
server/            FastAPI app: main.py (endpoints), rules.py (engine), db.py (SQLite)
apps/customer/     React + TS + Vite, port 3000
apps/ops/          React + TS + Vite, port 3001
docs/local/        official kit (gitignored — never edited)
product-note.docx  kit template response
decision-log.docx  kit template response
DEMO.md            step-by-step demo: file → ops → update → track → reset → 7/7
```
