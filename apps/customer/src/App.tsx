import { useEffect, useState } from 'react'
import { api } from './api'
import type { ClaimResponse, ClaimType, EstimateLine, Garage, Policy } from './types'
import { NEXT_STEPS } from './copy'
import Track from './Track'
import './App.css'

// Checklist per kit rule B1 — mirrors server/rules.py (backend is authoritative;
// this only drives the Level 1 checklist UI).
const REQUIRED_DOCS: Record<ClaimType, string[]> = {
  accident: ['RC', 'DRIVING_LICENCE', 'REPAIR_ESTIMATE', 'PHOTOS'],
  theft: ['RC', 'DRIVING_LICENCE', 'FIR', 'BOTH_KEYS'],
  flood: ['RC', 'PHOTOS', 'REPAIR_ESTIMATE'],
  glass: ['RC', 'PHOTOS', 'REPAIR_ESTIMATE'],
}

const CLAIM_TYPES: ClaimType[] = ['accident', 'theft', 'flood', 'glass']

// Kit M-4 part types (+ "total", which appears in the kit's practice data).
const PART_TYPES = ['plastic', 'rubber', 'fibreglass', 'glass', 'paint', 'labour', 'metal', 'total']

// Declaration causes — M-6 exclusions need mechanical/wear-and-tear to be selectable.
const CAUSES = ['collision', 'fire', 'theft', 'flood', 'glass', 'mechanical_breakdown', 'wear_and_tear', 'other']

function nowLocalMinutes(): string {
  // datetime-local value, second precision added on submit.
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

// Claim-type routes for simple hash navigation (shareable, testable, no router dep).
type Route = { view: 'home' | 'track'; id: string }

function parseHash(): Route {
  const h = window.location.hash.replace(/^#\/?/, '')
  const m = h.match(/^track(?:\/(.+))?$/)
  return m ? { view: 'track', id: m[1] ? decodeURIComponent(m[1]) : '' } : { view: 'home', id: '' }
}

function Confirmation({
  result,
  onAnother,
  onTrack,
}: {
  result: ClaimResponse
  onAnother: () => void
  onTrack: (claimId: string) => void
}) {
  const nextStep = NEXT_STEPS[result.status] ?? 'We are on it — every update will appear here automatically.'
  return (
    <section className="confirm-card">
      <div className="check-circle" aria-hidden="true">
        ✓
      </div>
      <h2>Claim filed. You're done!</h2>
      <p className="confirm-sub">
        Claim <strong>{result.claim_id}</strong> is already with our claims team. Save this ID — it's your key to
        live tracking.
      </p>

      <div className="payout-banner">
        <span>Estimated payout</span>
        <strong>₹{result.estimated_payable_inr.toLocaleString('en-IN')}</strong>
      </div>

      <dl className="result-grid">
        <dt>Status</dt>
        <dd>
          <span className={`badge ${result.status.toLowerCase()}`}>{result.status.replaceAll('_', ' ')}</span>
        </dd>
        <dt>Missing documents</dt>
        <dd>{result.missing_documents.length ? result.missing_documents.join(', ') : 'None — all set 🎉'}</dd>
        <dt>Flags</dt>
        <dd>{result.flags.length ? result.flags.join(', ').replaceAll('_', ' ') : 'None'}</dd>
      </dl>

      <div className="next-step">
        <h3>What happens next</h3>
        <p>{nextStep}</p>
      </div>

      <button type="button" onClick={() => onTrack(result.claim_id)}>
        Track this claim →
      </button>
      <button type="button" className="ghost" onClick={onAnother}>
        File another claim
      </button>
    </section>
  )
}

export default function App() {
  const [health, setHealth] = useState<'checking' | 'ok' | 'down'>('checking')
  const [policies, setPolicies] = useState<Policy[]>([])
  const [garages, setGarages] = useState<Garage[]>([])
  const [result, setResult] = useState<ClaimResponse | null>(null)
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)

  const [policyNo, setPolicyNo] = useState('')
  const [claimType, setClaimType] = useState<ClaimType>('accident')
  const [incidentDate, setIncidentDate] = useState('')
  const [reportedAt, setReportedAt] = useState(nowLocalMinutes())
  const [garageId, setGarageId] = useState('')
  const [description, setDescription] = useState('')
  const [validLicence, setValidLicence] = useState(true)
  const [alcohol, setAlcohol] = useState(false)
  const [commercial, setCommercial] = useState(false)
  const [cause, setCause] = useState('collision')
  const [docs, setDocs] = useState<Set<string>>(new Set(REQUIRED_DOCS.accident))
  const [lines, setLines] = useState<EstimateLine[]>([{ item: '', part_type: 'plastic', amount_inr: 0 }])
  const [route, setRoute] = useState<Route>(parseHash)

  useEffect(() => {
    api<{ status: string }>('/health')
      .then((h) => setHealth(h.status === 'ok' ? 'ok' : 'down'))
      .catch(() => setHealth('down'))
    api<{ policies: Policy[] }>('/api/policies').then((r) => setPolicies(r.policies)).catch((e) => setError(String(e)))
    api<{ garages: Garage[] }>('/api/garages').then((r) => setGarages(r.garages)).catch((e) => setError(String(e)))
  }, [])

  useEffect(() => {
    const onHash = () => setRoute(parseHash())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  const nav = (
    <nav className="topnav">
      <a href="#/" className={route.view === 'home' ? 'active' : ''}>
        File a claim
      </a>
      <a href="#/track" className={route.view === 'track' ? 'active' : ''}>
        Track a claim
      </a>
    </nav>
  )

  const statusDot = (
    <span className={`api-dot ${health}`}>
      {health === 'ok' ? 'connected' : health === 'checking' ? 'checking…' : 'offline'}
    </span>
  )

  const grossTotal = lines.reduce((sum, l) => sum + (Number(l.amount_inr) || 0), 0)

  function changeClaimType(type: ClaimType) {
    setClaimType(type)
    setDocs(new Set(REQUIRED_DOCS[type])) // default: all required docs ticked
  }

  function toggleDoc(doc: string) {
    setDocs((prev) => {
      const next = new Set(prev)
      if (next.has(doc)) next.delete(doc)
      else next.add(doc)
      return next
    })
  }

  function setLine(i: number, patch: Partial<EstimateLine>) {
    setLines((prev) => prev.map((l, idx) => (idx === i ? { ...l, ...patch } : l)))
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError('')
    setSubmitting(true)
    try {
      const payload = {
        policy_no: policyNo,
        claim_type: claimType,
        incident_date: incidentDate,
        reported_at: reportedAt.length === 16 ? `${reportedAt}:00` : reportedAt,
        garage_id: garageId,
        description,
        declarations: {
          driver_had_valid_licence: validLicence,
          alcohol_involved: alcohol,
          commercial_use: commercial,
          cause,
        },
        documents_submitted: REQUIRED_DOCS[claimType].filter((d) => docs.has(d)),
        estimate: lines.map((l) => ({ ...l, amount_inr: Number(l.amount_inr) || 0 })),
      }
      const res = await api<ClaimResponse>('/api/claims', { method: 'POST', body: JSON.stringify(payload) })
      setResult(res)
      window.scrollTo({ top: 0 })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setSubmitting(false)
    }
  }

  if (result) {
    return (
      <div className="shell">
        <header className="topbar">
          <span className="logo">
            🛡️ Claim<strong>Desk</strong>
          </span>
          {statusDot}
        </header>
        <main className="page">
          <Confirmation
            result={result}
            onAnother={() => {
              setResult(null)
              window.location.hash = '#/'
            }}
            onTrack={(claimId) => {
              setResult(null)
              window.location.hash = `#/track/${encodeURIComponent(claimId)}`
            }}
          />
        </main>
        <footer className="footer">ClaimDesk · ACKO Buildathon demo · synthetic data, not a real insurer</footer>
      </div>
    )
  }

  if (route.view === 'track') {
    return (
      <div className="shell">
        <header className="topbar">
          <span className="logo">
            🛡️ Claim<strong>Desk</strong>
          </span>
          {nav}
          {statusDot}
        </header>
        <main className="page page-narrow">
          <Track key={route.id} initialId={route.id} />
        </main>
        <footer className="footer">ClaimDesk · ACKO Buildathon demo · synthetic data, not a real insurer</footer>
      </div>
    )
  }

  return (
    <div className="shell">
      <header className="topbar">
        <span className="logo">
          🛡️ Claim<strong>Desk</strong>
        </span>
        {nav}
        {statusDot}
      </header>

      <section className="hero">
        <p className="hero-eyebrow">Car insurance claims, minus the headache</p>
        <h1>
          Claim it in minutes.
          <br />
          Not days.
        </h1>
        <p className="hero-sub">
          No paperwork maze. No hold music. Tell us what happened, tick a short checklist, and watch your payout
          update in real time.
        </p>
        <a className="cta" href="#file-claim">
          Start my claim — it's free →
        </a>
        <ul className="trust-row">
          <li>⚡ 2-minute filing</li>
          <li>📄 No uploads needed yet</li>
          <li>🔍 Live status tracking</li>
          <li>🤝 Real humans when it matters</li>
        </ul>

        <ol className="steps">
          <li>
            <span className="step-num">1</span>
            <strong>Tell us what happened</strong>
            <small>About 2 minutes, no jargon</small>
          </li>
          <li>
            <span className="step-num">2</span>
            <strong>Tick the document checklist</strong>
            <small>Photos and scans can wait</small>
          </li>
          <li>
            <span className="step-num">3</span>
            <strong>Track it to your bank account</strong>
            <small>Every update, live</small>
          </li>
        </ol>
      </section>

      <main id="file-claim" className="page">
        <h2 className="form-title">Let's get your claim moving 🚀</h2>
        <p className="form-sub">Rough details are perfectly fine — we fine-tune everything with the garage later.</p>

        {error && <p className="error">{error}</p>}

        <form className="card" onSubmit={submit}>
          <fieldset>
            <legend>🚗 Your car & the incident</legend>
            <label>
              Your policy
              <select value={policyNo} onChange={(e) => setPolicyNo(e.target.value)} required>
                <option value="" disabled>
                  Pick your policy…
                </option>
                {policies.map((p) => (
                  <option key={p.policy_no} value={p.policy_no}>
                    {p.policy_no} — {p.holder_first_name} — {p.vehicle.make_model} ({p.vehicle.reg_no})
                  </option>
                ))}
              </select>
            </label>

            <div className="type-chips" role="radiogroup" aria-label="Claim type">
              {CLAIM_TYPES.map((t) => (
                <label key={t} className={`chip ${claimType === t ? 'active' : ''}`}>
                  <input
                    type="radio"
                    name="claim_type"
                    value={t}
                    checked={claimType === t}
                    onChange={() => changeClaimType(t)}
                  />
                  {t === 'accident' && '💥 '}
                  {t === 'theft' && '🕵️ '}
                  {t === 'flood' && '🌊 '}
                  {t === 'glass' && '🪟 '}
                  {t}
                </label>
              ))}
            </div>

            <label>
              Where is the car being repaired?
              <select value={garageId} onChange={(e) => setGarageId(e.target.value)} required>
                <option value="" disabled>
                  Choose a garage…
                </option>
                {garages.map((g) => (
                  <option key={g.garage_id} value={g.garage_id}>
                    {g.name} ({g.city}){g.network ? ' — network ⚡ cashless' : ' — pay & get reimbursed'}
                  </option>
                ))}
              </select>
            </label>

            <div className="row">
              <label>
                When did it happen?
                <input type="date" value={incidentDate} onChange={(e) => setIncidentDate(e.target.value)} required />
              </label>
              <label>
                When are you telling us?
                <input type="datetime-local" value={reportedAt} onChange={(e) => setReportedAt(e.target.value)} required />
              </label>
            </div>

            <label>
              What happened?
              <textarea
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                rows={3}
                placeholder="In your own words — e.g. 'Bumper scraped while parking at the mall'"
                required
              />
            </label>
          </fieldset>

          <fieldset>
            <legend>✅ Quick declarations</legend>
            <p className="fieldset-hint">Honest answers keep your claim moving fast.</p>
            <label className="check">
              <input type="checkbox" checked={validLicence} onChange={(e) => setValidLicence(e.target.checked)} />
              The driver had a valid licence
            </label>
            <label className="check">
              <input type="checkbox" checked={alcohol} onChange={(e) => setAlcohol(e.target.checked)} />
              Alcohol or drugs were involved
            </label>
            <label className="check">
              <input type="checkbox" checked={commercial} onChange={(e) => setCommercial(e.target.checked)} />
              The car was used commercially (taxi, deliveries…)
            </label>
            <label>
              Main cause
              <select value={cause} onChange={(e) => setCause(e.target.value)}>
                {CAUSES.map((c) => (
                  <option key={c} value={c}>
                    {c.replaceAll('_', ' ')}
                  </option>
                ))}
              </select>
            </label>
          </fieldset>

          <fieldset>
            <legend>📄 Document checklist</legend>
            <p className="fieldset-hint">
              Just tick what you have on hand — this is a checklist, not an upload. You can send everything later.
            </p>
            {REQUIRED_DOCS[claimType].map((doc) => (
              <label className={`doc-check ${docs.has(doc) ? 'ticked' : ''}`} key={doc}>
                <input type="checkbox" checked={docs.has(doc)} onChange={() => toggleDoc(doc)} />
                <span className="doc-name">{doc.replaceAll('_', ' ')}</span>
                <span className="doc-state">{docs.has(doc) ? 'have it ✓' : 'missing'}</span>
              </label>
            ))}
          </fieldset>

          <fieldset>
            <legend>🧾 Repair estimate</legend>
            <p className="fieldset-hint">Ballpark is fine — the garage's final quote is what counts.</p>
            {lines.map((line, i) => (
              <div className="estimate-line" key={i}>
                <input
                  type="text"
                  value={line.item}
                  placeholder="Item (e.g. Front bumper)"
                  onChange={(e) => setLine(i, { item: e.target.value })}
                />
                <select value={line.part_type} onChange={(e) => setLine(i, { part_type: e.target.value })}>
                  {PART_TYPES.map((pt) => (
                    <option key={pt} value={pt}>
                      {pt}
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  min={0}
                  value={line.amount_inr}
                  onChange={(e) => setLine(i, { amount_inr: Number(e.target.value) })}
                />
                <button
                  type="button"
                  className="ghost"
                  onClick={() => setLines((prev) => prev.filter((_, idx) => idx !== i))}
                  disabled={lines.length === 1}
                  aria-label="Remove line"
                >
                  ✕
                </button>
              </div>
            ))}
            <div className="estimate-foot">
              <button type="button" className="ghost" onClick={() => setLines((prev) => [...prev, { item: '', part_type: 'plastic', amount_inr: 0 }])}>
                + Add a part
              </button>
              <p className="estimate-total">
                Gross estimate <strong>₹{grossTotal.toLocaleString('en-IN')}</strong>
              </p>
            </div>
          </fieldset>

          <button type="submit" className="submit" disabled={submitting}>
            {submitting ? 'Sending…' : 'File my claim — takes ~2 minutes'}
          </button>
          <p className="reassure">🔒 Your details stay private · 💬 Every update lands here · ⚡ Small claims are auto-approved</p>
        </form>
      </main>

      <footer className="footer">ClaimDesk · ACKO Buildathon demo · synthetic data, not a real insurer</footer>
    </div>
  )
}
