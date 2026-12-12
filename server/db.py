"""SQLite persistence for ClaimDesk.

Schema + seed/reset. The only data source is the official kit JSONs in
docs/local/2-student-kit/data/ (read-only reference material — see AGENTS.md).

Tables:
  policies      - from policies.json   (12 rows after reset)
  garages       - from garages.json    (11 rows after reset)
  claims        - from seed_claims.json (13 rows after reset); filings append
  notifications - B4 outbox            (0 rows after reset)
  audit_log     - ops actions          (0 rows after reset)

Persistence rules:
  - init_db() runs at startup: creates the schema and seeds ONLY when the
    database is empty, so data survives backend restarts.
  - reset_db() (POST /api/admin/reset) drops everything and reseeds exactly
    from the kit JSONs.
"""
import json
import sqlite3
from pathlib import Path

SERVER_DIR = Path(__file__).resolve().parent
REPO_ROOT = SERVER_DIR.parent
DATA_DIR = REPO_ROOT / "docs" / "local" / "2-student-kit" / "data"
DB_PATH = SERVER_DIR / "claimdesk.db"

SCHEMA = """
CREATE TABLE IF NOT EXISTS policies (
  policy_no              TEXT PRIMARY KEY,
  holder_first_name      TEXT NOT NULL,
  city                   TEXT NOT NULL,
  make_model             TEXT NOT NULL,
  reg_no                 TEXT NOT NULL,
  first_registration_date TEXT NOT NULL,
  idv_inr                INTEGER NOT NULL,
  start_date             TEXT NOT NULL,
  end_date               TEXT NOT NULL,
  zero_dep_addon         INTEGER NOT NULL,
  ncb_percent            INTEGER NOT NULL,
  base_od_premium_inr    INTEGER NOT NULL,
  data                   TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS garages (
  garage_id TEXT PRIMARY KEY,
  name      TEXT NOT NULL,
  city      TEXT NOT NULL,
  network   INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS claims (
  seq                 INTEGER NOT NULL,
  claim_id            TEXT PRIMARY KEY,
  policy_no           TEXT NOT NULL,
  claim_type          TEXT NOT NULL,
  incident_date       TEXT NOT NULL,
  reported_at         TEXT NOT NULL,
  garage_id           TEXT,
  status              TEXT NOT NULL,
  status_updated_at   TEXT,
  reminders_sent      INTEGER NOT NULL DEFAULT 0,
  last_reminder_at    TEXT,
  approved_amount_inr INTEGER,
  source              TEXT NOT NULL DEFAULT 'seed',
  data                TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS notifications (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  claim_id   TEXT NOT NULL,
  template   TEXT NOT NULL,
  payload    TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  claim_id   TEXT NOT NULL,
  actor      TEXT NOT NULL,
  action     TEXT NOT NULL,
  note       TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_claims_status ON claims(status);
CREATE INDEX IF NOT EXISTS idx_claims_policy ON claims(policy_no);
"""


def _load(name: str):
    if not DATA_DIR.exists():
        raise FileNotFoundError(
            f"Kit data not found at {DATA_DIR}. The official kit lives in "
            "docs/local/2-student-kit/data/ (gitignored) — see AGENTS.md."
        )
    with open(DATA_DIR / name) as f:
        return json.load(f)


def connect() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def _seed(conn: sqlite3.Connection) -> None:
    for p in _load("policies.json")["policies"]:
        v = p["vehicle"]
        conn.execute(
            "INSERT INTO policies VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                p["policy_no"],
                p["holder_first_name"],
                p["city"],
                v["make_model"],
                v["reg_no"],
                v["first_registration_date"],
                p["idv_inr"],
                p["start_date"],
                p["end_date"],
                1 if p["zero_dep_addon"] else 0,
                p["ncb_percent"],
                p["base_od_premium_inr"],
                json.dumps(p),
            ),
        )
    for g in _load("garages.json")["garages"]:
        conn.execute(
            "INSERT INTO garages VALUES (?,?,?,?)",
            (g["garage_id"], g["name"], g["city"], 1 if g["network"] else 0),
        )
    for seq, c in enumerate(_load("seed_claims.json")["claims"], start=1):
        conn.execute(
            "INSERT INTO claims VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                seq,
                c["claim_id"],
                c["policy_no"],
                c["claim_type"],
                c["incident_date"],
                c["reported_at"],
                c.get("garage_id"),
                c["status"],
                c.get("status_updated_at"),
                c.get("reminders_sent", 0),
                c.get("last_reminder_at"),
                c.get("approved_amount_inr"),
                "seed",
                json.dumps(c),
            ),
        )


def init_db() -> None:
    """Create schema; seed only when empty (keeps data across restarts)."""
    conn = connect()
    try:
        conn.executescript(SCHEMA)
        if conn.execute("SELECT COUNT(*) FROM claims").fetchone()[0] == 0:
            _seed(conn)
            conn.commit()
            print(f"[db] fresh database seeded from {DATA_DIR}")
        else:
            print("[db] existing database found — leaving data untouched")
    finally:
        conn.close()


def reset_db() -> None:
    """Drop everything and reseed exactly from the kit JSONs."""
    conn = connect()
    try:
        conn.executescript(
            """
            DROP TABLE IF EXISTS notifications;
            DROP TABLE IF EXISTS audit_log;
            DROP TABLE IF EXISTS claims;
            DROP TABLE IF EXISTS garages;
            DROP TABLE IF EXISTS policies;
            """
        )
        conn.executescript(SCHEMA)
        _seed(conn)
        conn.commit()
    finally:
        conn.close()
