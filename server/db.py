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
from datetime import datetime
from pathlib import Path

import rules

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
CREATE TABLE IF NOT EXISTS claim_images (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  claim_id   TEXT NOT NULL,
  filename   TEXT NOT NULL,
  mime       TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  data       TEXT NOT NULL,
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
            DROP TABLE IF EXISTS claim_images;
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


# --- claim helpers (Task 3: customer filing) -------------------------------


def next_claim_id(conn: sqlite3.Connection) -> str:
    """Continue the CL-0xxx sequence after the seed data (CL-0114, ...)."""
    (max_n,) = conn.execute(
        "SELECT COALESCE(MAX(CAST(SUBSTR(claim_id, 4) AS INTEGER)), 0) "
        "FROM claims WHERE claim_id LIKE 'CL-%'"
    ).fetchone()
    return f"CL-{max_n + 1:04d}"


def get_policy(conn: sqlite3.Connection, policy_no: str) -> dict | None:
    row = conn.execute("SELECT data FROM policies WHERE policy_no=?", (policy_no,)).fetchone()
    return json.loads(row["data"]) if row else None


def get_garage(conn: sqlite3.Connection, garage_id: str | None) -> dict | None:
    if not garage_id:
        return None
    row = conn.execute("SELECT * FROM garages WHERE garage_id=?", (garage_id,)).fetchone()
    return dict(row) if row else None


def list_garages(conn: sqlite3.Connection) -> list[dict]:
    return [dict(r) for r in conn.execute("SELECT * FROM garages ORDER BY garage_id")]


def create_claim(conn: sqlite3.Connection, claim: dict, evaluation: dict) -> None:
    """Persist a newly filed claim, its B4 outbox rows, and a FILED audit row."""
    (seq,) = conn.execute("SELECT COALESCE(MAX(seq), 0) + 1 FROM claims").fetchone()
    stored = {
        **claim,
        "status": evaluation["status"],
        "status_updated_at": claim["reported_at"],
        "reminders_sent": 0,
        "last_reminder_at": None,
        "approved_amount_inr": None,
        "source": "customer",
        "evaluation": evaluation,
    }
    conn.execute(
        "INSERT INTO claims VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (
            seq,
            claim["claim_id"],
            claim["policy_no"],
            claim["claim_type"],
            claim["incident_date"],
            claim["reported_at"],
            claim.get("garage_id"),
            evaluation["status"],
            claim["reported_at"],
            0,
            None,
            None,
            "customer",
            json.dumps(stored),
        ),
    )
    for template in evaluation["notifications"]:
        payload = rules.notification_payload(template, claim, evaluation)
        conn.execute(
            "INSERT INTO notifications (claim_id, template, payload, created_at) VALUES (?,?,?,?)",
            (claim["claim_id"], template, json.dumps(payload), claim["reported_at"]),
        )
    conn.execute(
        "INSERT INTO audit_log (claim_id, actor, action, note, created_at) VALUES (?,?,?,?,?)",
        (claim["claim_id"], "customer", "FILED", claim.get("description", ""), claim["reported_at"]),
    )


def claims_for_policy(conn: sqlite3.Connection, policy_no: str) -> list[dict]:
    """Stored claim dicts for one policy — the existing-claims input that
    duplicate / zero-dep rules evaluate against."""
    rows = conn.execute("SELECT data FROM claims WHERE policy_no=?", (policy_no,)).fetchall()
    return [json.loads(r["data"]) for r in rows]


def sla_rows(conn: sqlite3.Connection) -> list[dict]:
    """Inputs for the B5 SLA scan: every claim with its reminder/anchor fields,
    plus whether an SLA_BREACH alert was already raised (S3 dedupe)."""
    out = []
    for row in conn.execute(
        "SELECT claim_id, status, status_updated_at, reminders_sent, last_reminder_at, data "
        "FROM claims ORDER BY seq"
    ):
        d = json.loads(row["data"])
        breach = conn.execute(
            "SELECT 1 FROM notifications WHERE claim_id=? AND template='SLA_BREACH' LIMIT 1",
            (row["claim_id"],),
        ).fetchone()
        out.append(
            {
                "claim_id": row["claim_id"],
                "status": row["status"],
                "status_updated_at": row["status_updated_at"],
                "reported_at": d.get("reported_at"),
                "reminders_sent": row["reminders_sent"],
                "last_reminder_at": row["last_reminder_at"],
                "breach_notified": bool(breach),
            }
        )
    return out


def apply_sla(conn: sqlite3.Connection, now: str, candidates: list[dict]) -> list[dict]:
    """Run rules.sla_scan and persist the mutations (reminders, auto-close,
    breach alerts) in one transaction. Returns the contract action list."""
    results = rules.sla_scan(now, candidates)

    for r in results:
        cid = r["claim_id"]
        row = conn.execute("SELECT data FROM claims WHERE claim_id=?", (cid,)).fetchone()
        if not row:
            continue
        d = json.loads(row["data"])

        if r["action"] == "REMINDER_SENT":
            count = (conn.execute("SELECT reminders_sent FROM claims WHERE claim_id=?", (cid,)).fetchone()[0]) + 1
            conn.execute(
                "UPDATE claims SET reminders_sent=?, last_reminder_at=? WHERE claim_id=?",
                (count, now, cid),
            )
            d["reminders_sent"] = count
            d["last_reminder_at"] = now
            conn.execute("UPDATE claims SET data=? WHERE claim_id=?", (json.dumps(d), cid))
            payload = {"missing_documents": rules.missing_documents(d)}
            conn.execute(
                "INSERT INTO notifications (claim_id, template, payload, created_at) VALUES (?,?,?,?)",
                (cid, "REMINDER", json.dumps(payload), now),
            )

        elif r["action"] == "AUTO_CLOSED":
            d["status"] = "AUTO_CLOSED"
            d["status_updated_at"] = now
            d.setdefault("status_history", []).append(
                {
                    "from": d.get("status", "DOCS_PENDING"),
                    "to": "AUTO_CLOSED",
                    "at": now,
                    "actor": "sla-job",
                    "note": "Auto-closed: 3 reminders sent with no response for 15 days.",
                }
            )
            conn.execute(
                "UPDATE claims SET status='AUTO_CLOSED', status_updated_at=?, data=? WHERE claim_id=?",
                (now, json.dumps(d), cid),
            )
            conn.execute(
                "INSERT INTO notifications (claim_id, template, payload, created_at) VALUES (?,?,?,?)",
                (cid, "AUTO_CLOSED", json.dumps({"claim_id": cid}), now),
            )
            conn.execute(
                "INSERT INTO audit_log (claim_id, actor, action, note, created_at) VALUES (?,?,?,?,?)",
                (cid, "sla-job", "AUTO_CLOSED", "Auto-closed after 3 unanswered reminders (15 days).", now),
            )

        elif r["action"] == "SLA_BREACH":
            conn.execute(
                "INSERT INTO notifications (claim_id, template, payload, created_at) VALUES (?,?,?,?)",
                (cid, "SLA_BREACH", json.dumps({"to": "ops-lead", "claim_id": cid}), now),
            )

    conn.commit()
    return [{"claim_id": r["claim_id"], "action": r["action"]} for r in results]


def list_claims(conn: sqlite3.Connection) -> list[dict]:
    """Queue view: one row per claim, seed and customer filings alike."""
    out = []
    for row in conn.execute("SELECT data, source FROM claims ORDER BY seq"):
        d = json.loads(row["data"])
        ev = d.get("evaluation") or {}
        out.append(
            {
                "claim_id": d["claim_id"],
                "policy_no": d["policy_no"],
                "claim_type": d["claim_type"],
                "incident_date": d["incident_date"],
                "reported_at": d["reported_at"],
                "garage_id": d.get("garage_id"),
                "status": d["status"],
                "estimated_payable_inr": ev.get("estimated_payable_inr"),
                "flags": ev.get("flags", []),
                "source": row["source"],
            }
        )
    return out


# --- claim photos (additive feature; judge contract untouched) ---------------

MAX_IMAGES_PER_CLAIM = 3
MAX_IMAGE_BYTES = 6_000_000  # decoded size cap (uploads are resized client-side)


def add_image(
    conn: sqlite3.Connection, claim_id: str, filename: str, mime: str, size_bytes: int, data_b64: str
) -> dict:
    """Store one car photo for a claim. Raises LookupError if the claim is
    unknown and ValueError if the per-claim cap is reached."""
    if not conn.execute("SELECT 1 FROM claims WHERE claim_id=?", (claim_id,)).fetchone():
        raise LookupError(f"unknown claim_id: {claim_id}")
    count = conn.execute("SELECT COUNT(*) FROM claim_images WHERE claim_id=?", (claim_id,)).fetchone()[0]
    if count >= MAX_IMAGES_PER_CLAIM:
        raise ValueError(f"photo limit reached ({MAX_IMAGES_PER_CLAIM} per claim)")
    created = datetime.now().strftime("%Y-%m-%dT%H:%M:%S")  # naive IST, no suffix
    cur = conn.execute(
        "INSERT INTO claim_images (claim_id, filename, mime, size_bytes, data, created_at) VALUES (?,?,?,?,?,?)",
        (claim_id, filename, mime, size_bytes, data_b64, created),
    )
    conn.commit()
    return {
        "id": cur.lastrowid,
        "claim_id": claim_id,
        "filename": filename,
        "mime": mime,
        "size_bytes": size_bytes,
        "created_at": created,
        "data_url": f"data:{mime};base64,{data_b64}",
    }


def list_images(conn: sqlite3.Connection, claim_id: str) -> list[dict]:
    """All photos for a claim, oldest first, with inline data URLs so the UIs
    can render them without a second request."""
    out = []
    for r in conn.execute(
        "SELECT id, claim_id, filename, mime, size_bytes, data, created_at "
        "FROM claim_images WHERE claim_id=? ORDER BY id",
        (claim_id,),
    ):
        out.append(
            {
                "id": r["id"],
                "claim_id": r["claim_id"],
                "filename": r["filename"],
                "mime": r["mime"],
                "size_bytes": r["size_bytes"],
                "created_at": r["created_at"],
                "data_url": f"data:{r['mime']};base64,{r['data']}",
            }
        )
    return out


def get_claim(conn: sqlite3.Connection, claim_id: str) -> dict | None:
    """Full claim (data JSON) plus outbox, audit trail, and a policy summary
    for detail/tracking views."""
    row = conn.execute("SELECT data FROM claims WHERE claim_id=?", (claim_id,)).fetchone()
    if not row:
        return None
    d = json.loads(row["data"])
    prow = conn.execute("SELECT data FROM policies WHERE policy_no=?", (d["policy_no"],)).fetchone()
    if prow:
        p = json.loads(prow["data"])
        d["policy"] = {
            "holder_first_name": p["holder_first_name"],
            "city": p["city"],
            "vehicle": p["vehicle"],
        }
    d["outbox"] = [
        dict(r)
        for r in conn.execute(
            "SELECT template, payload, created_at FROM notifications WHERE claim_id=? ORDER BY id",
            (claim_id,),
        )
    ]
    d["audit"] = [
        dict(r)
        for r in conn.execute(
            "SELECT actor, action, note, created_at FROM audit_log WHERE claim_id=? ORDER BY id",
            (claim_id,),
        )
    ]
    d["photos"] = list_images(conn, claim_id)
    return d


# B4 templates emitted when ops sets a status directly. REJECT_RECOMMENDED gets
# NO automatic message (kit B4: a human must confirm before the customer is
# told) — statuses not listed here emit nothing on update.
B4_UPDATE_TEMPLATES = {
    "DOCS_PENDING": "DOCS_MISSING",
    "FAST_TRACK_APPROVED": "APPROVED",
    "CUSTOMER_CONFIRMATION_PENDING": "NCB_ADVISORY",
}


def update_claim_status(
    conn: sqlite3.Connection, claim_id: str, new_status: str, note: str, actor: str
) -> dict | None:
    """Ops update: set status, stamp status_updated_at, append one audit_log row,
    add a status_history entry to the claim, and write B4 outbox rows where the
    kit maps the new status to a template. Returns None if the claim is unknown."""
    row = conn.execute("SELECT data FROM claims WHERE claim_id=?", (claim_id,)).fetchone()
    if not row:
        return None

    d = json.loads(row["data"])
    old_status = d["status"]
    now = datetime.now().strftime("%Y-%m-%dT%H:%M:%S")  # naive IST, no suffix

    d["status"] = new_status
    d["status_updated_at"] = now
    d.setdefault("status_history", []).append(
        {"from": old_status, "to": new_status, "at": now, "actor": actor, "note": note}
    )
    conn.execute(
        "UPDATE claims SET status=?, status_updated_at=?, data=? WHERE claim_id=?",
        (new_status, now, json.dumps(d), claim_id),
    )

    conn.execute(
        "INSERT INTO audit_log (claim_id, actor, action, note, created_at) VALUES (?,?,?,?,?)",
        (claim_id, actor, "STATUS_UPDATED", note, now),
    )

    template = B4_UPDATE_TEMPLATES.get(new_status)
    if template:
        evaluation = d.get("evaluation") or {}
        prow = conn.execute("SELECT data FROM policies WHERE policy_no=?", (d["policy_no"],)).fetchone()
        stake = rules.ncb_at_stake_inr(json.loads(prow["data"])) if prow else 0
        evaluation = {
            "status": new_status,
            "estimated_payable_inr": evaluation.get(
                "estimated_payable_inr", d.get("approved_amount_inr")
            ),
            "missing_documents": rules.missing_documents(d),
            "ncb_at_stake_inr": stake,
        }
        payload = rules.notification_payload(template, d, evaluation)
        conn.execute(
            "INSERT INTO notifications (claim_id, template, payload, created_at) VALUES (?,?,?,?)",
            (claim_id, template, json.dumps(payload), now),
        )

    conn.commit()
    return {
        "claim_id": claim_id,
        "previous_status": old_status,
        "status": new_status,
        "status_updated_at": now,
        "notification": template,
    }
