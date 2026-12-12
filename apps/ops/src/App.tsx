import { useCallback, useEffect, useRef, useState } from 'react'
import { api } from './api'
import type { ClaimDetail, QueueClaim, UpdateResult } from './types'
import './App.css'

// Statuses that appear in the kit (B3 triage outcomes + ops lifecycle).
const STATUSES = [
  'DOCS_PENDING',
  'MANUAL_REVIEW',
  'SENIOR_REVIEW',
  'FAST_TRACK_APPROVED',
  'CUSTOMER_CONFIRMATION_PENDING',
  'REJECT_RECOMMENDED',
  'APPROVED',
  'SETTLED',
  'REJECTED',
  'AUTO_CLOSED',
]

const CLAIM_TYPES = ['accident', 'theft', 'flood', 'glass']

const inr = (n: number | null | undefined) =>
  n === null || n === undefined ? '—' : `₹${n.toLocaleString('en-IN')}`

function StatusBadge({ status }: { status: string }) {
  return <span className={`badge ${status.toLowerCase()}`}>{status.replaceAll('_', ' ')}</span>
}

function Queue({
  claims,
  onOpen,
}: {
  claims: QueueClaim[]
  onOpen: (id: string) => void
}) {
  const [status, setStatus] = useState('')
  const [type, setType] = useState('')
  const [flag, setFlag] = useState('')
  const [q, setQ] = useState('')

  const allFlags = [...new Set(claims.flatMap((c) => c.flags))].sort()

  const filtered = claims.filter(
    (c) =>
      (!status || c.status === status) &&
      (!type || c.claim_type === type) &&
      (!flag || c.flags.includes(flag)) &&
      (!q ||
        c.claim_id.toLowerCase().includes(q.toLowerCase()) ||
        c.policy_no.toLowerCase().includes(q.toLowerCase())),
  )

  return (
    <>
      <div className="toolbar">
        <input
          className="search"
          placeholder="Search claim ID or policy…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <select value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All status</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {s.replaceAll('_', ' ')}
            </option>
          ))}
        </select>
        <select value={type} onChange={(e) => setType(e.target.value)}>
          <option value="">All types</option>
          {CLAIM_TYPES.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
        <select value={flag} onChange={(e) => setFlag(e.target.value)}>
          <option value="">All flags</option>
          {allFlags.map((f) => (
            <option key={f} value={f}>
              {f.replaceAll('_', ' ')}
            </option>
          ))}
        </select>
      </div>

      <p className="count">
        {filtered.length} of {claims.length} claims
      </p>

      <table className="queue">
        <thead>
          <tr>
            <th>Claim</th>
            <th>Policy</th>
            <th>Type</th>
            <th>Incident</th>
            <th>Status</th>
            <th>Payout</th>
            <th>Flags</th>
            <th>Source</th>
          </tr>
        </thead>
        <tbody>
          {filtered.map((c) => (
            <tr key={c.claim_id} onClick={() => onOpen(c.claim_id)}>
              <td className="mono">{c.claim_id}</td>
              <td className="mono">{c.policy_no}</td>
              <td>{c.claim_type}</td>
              <td>{c.incident_date}</td>
              <td>
                <StatusBadge status={c.status} />
              </td>
              <td className="num">{inr(c.estimated_payable_inr)}</td>
              <td className="flags">{c.flags.length ? c.flags.join(', ').replaceAll('_', ' ') : '—'}</td>
              <td>
                <span className={`src ${c.source}`}>{c.source === 'customer' ? 'customer' : 'seed'}</span>
              </td>
            </tr>
          ))}
          {!filtered.length && (
            <tr>
              <td colSpan={8} className="empty">
                No claims match these filters.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </>
  )
}

function Detail({
  detail,
  onBack,
  onUpdated,
}: {
  detail: ClaimDetail
  onBack: () => void
  onUpdated: () => void
}) {
  const [newStatus, setNewStatus] = useState('')
  const [note, setNote] = useState('')
  const [actor, setActor] = useState('ops-agent')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [lastResult, setLastResult] = useState<UpdateResult | null>(null)

  // Claims-receiver assistant (Level 3): grounded in this stored claim.
  const [copilotBusy, setCopilotBusy] = useState(false)
  const [copilotQ, setCopilotQ] = useState('')
  const [copilotMsgs, setCopilotMsgs] = useState<{ role: 'user' | 'bot'; text: string; suggestions?: string[] }[]>([
    {
      role: 'bot',
      text: 'Claims-receiver assistant ready 🤖 — I read this claim, its policy history and the kit rules.',
      suggestions: ['Summarize this claim', 'Why this status?', 'What should I do next?', 'Any risks?'],
    },
  ])
  const copilotEndRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    copilotEndRef.current?.scrollIntoView({ block: 'nearest' })
  }, [copilotMsgs, copilotBusy])

  async function askCopilot(q: string) {
    const question = q.trim()
    if (!question || copilotBusy) return
    setCopilotMsgs((prev) => [...prev, { role: 'user', text: question }])
    setCopilotQ('')
    setCopilotBusy(true)
    try {
      const res = await api<{ reply: string; suggestions: string[] }>('/api/assistant/ops', {
        method: 'POST',
        body: JSON.stringify({ claim_id: detail.claim_id, question }),
      })
      setCopilotMsgs((prev) => [...prev, { role: 'bot', text: res.reply, suggestions: res.suggestions }])
    } catch (err) {
      setCopilotMsgs((prev) => [
        ...prev,
        { role: 'bot', text: err instanceof Error && err.message.startsWith('404') ? 'Unknown claim.' : 'Assistant unavailable right now — try again.' },
      ])
    } finally {
      setCopilotBusy(false)
    }
  }

  const evaluation = detail.evaluation
  const gross = (detail.estimate ?? []).reduce((s, l) => s + (Number(l.amount_inr) || 0), 0)

  async function submitUpdate(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    setBusy(true)
    try {
      const res = await api<UpdateResult>(`/api/claims/${detail.claim_id}/updates`, {
        method: 'POST',
        body: JSON.stringify({ new_status: newStatus, note, actor }),
      })
      setLastResult(res)
      setNote('')
      setNewStatus('')
      onUpdated()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <button type="button" className="back" onClick={onBack}>
        ← Back to queue
      </button>

      <section className="detail-head card">
        <div>
          <h2 className="mono">{detail.claim_id}</h2>
          <p className="sub">
            {detail.policy_no} · {detail.claim_type} · incident {detail.incident_date} · reported{' '}
            {detail.reported_at}
            {detail.garage_id ? ` · garage ${detail.garage_id}` : ''}
          </p>
        </div>
        <div className="head-right">
          <StatusBadge status={detail.status} />
          <p className="payout">
            {inr(evaluation?.estimated_payable_inr ?? detail.approved_amount_inr)}
            <small> estimated payable</small>
          </p>
        </div>
      </section>

      <div className="detail-grid">
        <section className="card">
          <h3>Incident</h3>
          <p className="desc">{detail.description || '—'}</p>
          {detail.declarations && (
            <ul className="decl">
              <li className={detail.declarations.driver_had_valid_licence ? 'ok' : 'bad'}>
                valid licence: {String(detail.declarations.driver_had_valid_licence)}
              </li>
              <li className={detail.declarations.alcohol_involved ? 'bad' : 'ok'}>
                alcohol involved: {String(detail.declarations.alcohol_involved)}
              </li>
              <li className={detail.declarations.commercial_use ? 'bad' : 'ok'}>
                commercial use: {String(detail.declarations.commercial_use)}
              </li>
              <li>cause: {detail.declarations.cause.replaceAll('_', ' ')}</li>
            </ul>
          )}

          <h3>Documents {evaluation?.missing_documents.length ? `(${evaluation.missing_documents.length} missing)` : ''}</h3>
          <ul className="docs">
            {(detail.documents_submitted ?? []).map((d) => (
              <li key={d} className="ok">
                {d.replaceAll('_', ' ')} ✓
              </li>
            ))}
            {(evaluation?.missing_documents ?? []).map((d) => (
              <li key={d} className="bad">
                {d.replaceAll('_', ' ')} — missing
              </li>
            ))}
            {!detail.documents_submitted?.length && !evaluation?.missing_documents.length && <li>none recorded</li>}
          </ul>

          <h3>Estimate {detail.estimate?.length ? `(gross ₹${gross.toLocaleString('en-IN')})` : ''}</h3>
          {detail.estimate?.length ? (
            <table className="mini">
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Part</th>
                  <th>Amount</th>
                </tr>
              </thead>
              <tbody>
                {detail.estimate.map((l, i) => (
                  <tr key={i}>
                    <td>{l.item || '—'}</td>
                    <td>{l.part_type}</td>
                    <td className="num">{inr(l.amount_inr)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="muted">No estimate lines.</p>
          )}

          {evaluation?.flags.length ? (
            <>
              <h3>Triage flags</h3>
              <p className="flags-line">{evaluation.flags.join(', ').replaceAll('_', ' ')}</p>
            </>
          ) : null}

          <h3>
            Car photos{' '}
            {detail.photos?.length ? (
              <span className="muted">({detail.photos.length})</span>
            ) : (
              ''
            )}
          </h3>
          {detail.photos?.length ? (
            <div className="photo-grid">
              {detail.photos.map((p) => (
                <a key={p.id} className="photo-cell" href={p.data_url} target="_blank" rel="noreferrer" title={`${p.filename} · ${p.created_at}`}>
                  <img src={p.data_url} alt={p.filename} />
                  <span>
                    {p.filename} · {Math.round(p.size_bytes / 1024)} KB
                  </span>
                </a>
              ))}
            </div>
          ) : (
            <p className="muted">No photos attached.</p>
          )}
        </section>

        <section className="card">
          <h3>Update status</h3>
          <p className="hint">Every change is saved with the actor and note in the audit trail.</p>
          <form onSubmit={submitUpdate} className="update-form">
            <label>
              New status
              <select value={newStatus} onChange={(e) => setNewStatus(e.target.value)} required>
                <option value="" disabled>
                  Choose status…
                </option>
                {STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {s.replaceAll('_', ' ')}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Note
              <textarea
                rows={2}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="Why this change? (goes to the audit trail)"
              />
            </label>
            <label>
              Actor
              <input type="text" value={actor} onChange={(e) => setActor(e.target.value)} required />
            </label>
            <button type="submit" disabled={busy || !newStatus || !actor}>
              {busy ? 'Saving…' : 'Apply update'}
            </button>
          </form>
          {lastResult && (
            <p className="update-ok">
              ✓ {lastResult.previous_status.replaceAll('_', ' ')} → {lastResult.status.replaceAll('_', ' ')} at{' '}
              {lastResult.status_updated_at}
              {lastResult.notification ? ` · customer notified: ${lastResult.notification}` : ' · no customer notification'}
            </p>
          )}
          {error && <p className="error">{error}</p>}

          <h3>Status timeline</h3>
          <p className="hint">Who changed what, and when.</p>
          <ul className="timeline">
            {(detail.status_history ?? []).length === 0 && (
              <li className="muted">No manual status changes yet.</li>
            )}
            {(detail.status_history ?? [])
              .slice()
              .reverse()
              .map((h, i) => (
                <li key={i}>
                  <StatusBadge status={h.to} />
                  <span className="tl-meta">
                    {h.from.replaceAll('_', ' ')} → {h.to.replaceAll('_', ' ')} · {h.actor} · {h.at}
                  </span>
                  {h.note && <p className="tl-note">“{h.note}”</p>}
                </li>
              ))}
          </ul>

          <h3>Audit trail</h3>
          <p className="hint">Permanent log — every action on this claim.</p>
          <ul className="timeline">
            {detail.audit.map((a, i) => (
              <li key={i}>
                <span className="tl-meta">
                  <strong>{a.action.replaceAll('_', ' ')}</strong> · {a.actor} · {a.created_at}
                </span>
                {a.note && <p className="tl-note">“{a.note}”</p>}
              </li>
            ))}
          </ul>

          <h3>Notifications outbox</h3>
          <p className="hint">Messages sent to the customer.</p>
          <ul className="timeline">
            {detail.outbox.length === 0 && <li className="muted">Nothing sent.</li>}
            {detail.outbox.map((n, i) => (
              <li key={i}>
                <span className="tl-meta">
                  <strong>{n.template.replaceAll('_', ' ')}</strong> · {n.created_at}
                </span>
                {n.payload && n.payload !== '{}' && <p className="tl-note mono">{n.payload}</p>}
              </li>
            ))}
          </ul>
        </section>
      </div>

      <section className="card copilot">
        <h3>🤖 Claims-receiver assistant</h3>
        <p className="hint">Grounded in this claim, its policy and the kit rules — nothing invented.</p>
        <div className="chat-msgs dark">
          {copilotMsgs.map((m, i) => (
            <div key={i} className={`chat-msg ${m.role}`}>
              <p>{m.text}</p>
              {m.suggestions?.length ? (
                <div className="chat-chips">
                  {m.suggestions.map((s) => (
                    <button key={s} type="button" onClick={() => askCopilot(s)}>
                      {s}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ))}
          {copilotBusy && (
            <div className="chat-msg bot">
              <p>…</p>
            </div>
          )}
          <div ref={copilotEndRef} />
        </div>
        <form
          className="chat-input dark"
          onSubmit={(e) => {
            e.preventDefault()
            askCopilot(copilotQ)
          }}
        >
          <input
            value={copilotQ}
            onChange={(e) => setCopilotQ(e.target.value)}
            placeholder="Ask about routing, risks, payout math, next step…"
          />
          <button type="submit" disabled={copilotBusy || !copilotQ.trim()} aria-label="Send">
            ➤
          </button>
        </form>
      </section>
    </>
  )
}

export default function App() {
  const [health, setHealth] = useState<'checking' | 'ok' | 'down'>('checking')
  const [claims, setClaims] = useState<QueueClaim[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detail, setDetail] = useState<ClaimDetail | null>(null)
  const [error, setError] = useState('')

  const loadQueue = useCallback(() => {
    api<{ claims: QueueClaim[] }>('/api/claims')
      .then((r) => setClaims(r.claims))
      .catch((e) => setError(String(e)))
  }, [])

  const loadDetail = useCallback((id: string) => {
    api<ClaimDetail>(`/api/claims/${id}`)
      .then(setDetail)
      .catch((e) => setError(String(e)))
  }, [])

  useEffect(() => {
    api<{ status: string }>('/health')
      .then((h) => setHealth(h.status === 'ok' ? 'ok' : 'down'))
      .catch(() => setHealth('down'))
    loadQueue()
  }, [loadQueue])

  function open(id: string) {
    setSelectedId(id)
    setDetail(null)
    loadDetail(id)
  }

  function onUpdated() {
    loadQueue()
    if (selectedId) loadDetail(selectedId)
  }

  return (
    <div className="shell">
      <header className="topbar">
        <span className="logo">
          🛡️ Claim<strong>Desk</strong> Ops
        </span>
        <span className={`api-dot ${health}`}>
          {health === 'ok' ? 'connected' : health === 'checking' ? 'checking…' : 'offline'}
        </span>
      </header>

      <main className="page">
        <h1>Claims queue</h1>
        <p className="page-sub">Click a claim to review its details and update its status.</p>
        {error && <p className="error">{error}</p>}
        {selectedId && detail ? (
          <Detail key={detail.claim_id} detail={detail} onBack={() => setSelectedId(null)} onUpdated={onUpdated} />
        ) : selectedId ? (
          <p className="muted">Loading claim…</p>
        ) : (
          <Queue claims={claims} onOpen={open} />
        )}
      </main>

      <footer className="footer">ClaimDesk Ops · ACKO Buildathon demo · synthetic data, not a real insurer</footer>
    </div>
  )
}
