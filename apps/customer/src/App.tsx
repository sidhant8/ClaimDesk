import { useEffect, useRef, useState } from 'react'
import { api } from './api'
import type { ClaimPhoto, ClaimResponse, ClaimType, EstimateLine, Garage, Policy, PreviewResponse } from './types'
import { NEXT_STEPS } from './copy'
import Track from './Track'
import './App.css'

// Car photos per claim (product-owner approved additive feature).
const MAX_PHOTOS = 3
const MAX_PHOTO_EDGE = 900 // px — resized in-browser so uploads stay small

// Staged photo before it has a claim to live on.
type StagedPhoto = { filename: string; mime: string; data_base64: string; data_url: string }

// Shrink + re-encode to JPEG in the browser: no backend image deps needed.
function resizeImage(file: File): Promise<StagedPhoto> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('could not read that file'))
    reader.onload = () => {
      const img = new Image()
      img.onerror = () => reject(new Error('that file is not a readable image'))
      img.onload = () => {
        const scale = Math.min(1, MAX_PHOTO_EDGE / Math.max(img.width, img.height))
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(img.width * scale))
        canvas.height = Math.max(1, Math.round(img.height * scale))
        const ctx = canvas.getContext('2d')
        if (!ctx) return reject(new Error('canvas unavailable'))
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
        const dataUrl = canvas.toDataURL('image/jpeg', 0.8)
        resolve({
          filename: file.name.replace(/\.[^.]+$/, '') + '.jpg',
          mime: 'image/jpeg',
          data_base64: dataUrl.slice(dataUrl.indexOf(',') + 1),
          data_url: dataUrl,
        })
      }
      img.src = String(reader.result)
    }
    reader.readAsDataURL(file)
  })
}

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

// Image-like icon tiles — inline, so the demo runs fully offline.
const DOC_ICONS: Record<string, string> = {
  RC: '🚘',
  DRIVING_LICENCE: '🪪',
  REPAIR_ESTIMATE: '🧾',
  PHOTOS: '📷',
  FIR: '🚨',
  BOTH_KEYS: '🔑',
}

// Hand-drawn hero illustration: car + approval shield (pure SVG, no assets).
function HeroArt() {
  return (
    <svg viewBox="0 0 220 170" className="hero-art" aria-hidden="true">
      <defs>
        <linearGradient id="carBody" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ffffff" stopOpacity="0.97" />
          <stop offset="1" stopColor="#d7f2e6" stopOpacity="0.92" />
        </linearGradient>
        <linearGradient id="shieldGrad" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ffd166" />
          <stop offset="1" stopColor="#ffb347" />
        </linearGradient>
      </defs>
      <ellipse cx="110" cy="150" rx="92" ry="9" fill="rgba(6,78,59,0.25)" />
      <rect x="18" y="132" width="184" height="7" rx="3.5" fill="rgba(255,255,255,0.35)" />
      <path
        d="M32 122 c0-14 10-24 26-26 l14-16 c4-5 10-8 17-8 h32 c8 0 15 4 19 10 l10 15 c18 3 28 11 28 25 v6 c0 4-3 6-7 6 h-132 c-4 0-7-2-7-6 z"
        fill="url(#carBody)"
      />
      <path d="M80 82 h28 v-9 c0-2 2-4 4-4 h12 l13 17 z" fill="#8fd3bd" />
      <path d="M118 69 h16 c5 0 9 2 12 6 l8 12 h-36 z" fill="#8fd3bd" />
      <circle cx="68" cy="130" r="12" fill="#12212e" />
      <circle cx="68" cy="130" r="5" fill="#8fd3bd" />
      <circle cx="154" cy="130" r="12" fill="#12212e" />
      <circle cx="154" cy="130" r="5" fill="#8fd3bd" />
      <path d="M176 22 l20 8 v15 c0 13-9 22-20 26 -11-4-20-13-20-26 v-15 z" fill="url(#shieldGrad)" stroke="#ffffff" strokeWidth="3.5" />
      <path d="M167 47 l7 7 13-14" stroke="#12212e" strokeWidth="4.5" fill="none" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="42" cy="42" r="4" fill="rgba(255,255,255,0.7)" />
      <circle cx="206" cy="70" r="5" fill="rgba(255,255,255,0.5)" />
      <circle cx="26" cy="96" r="3" fill="rgba(255,255,255,0.6)" />
    </svg>
  )
}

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
  photos,
  onAnother,
  onTrack,
}: {
  result: ClaimResponse
  photos: ClaimPhoto[]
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

      {photos.length > 0 && (
        <div className="photo-strip">
          <p className="photo-strip-label">📷 {photos.length === 1 ? 'Photo attached' : `${photos.length} photos attached`}</p>
          <div className="photo-thumbs">
            {photos.map((p) => (
              <img key={p.id} src={p.data_url} alt={p.filename} />
            ))}
          </div>
        </div>
      )}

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
  const [docs, setDocs] = useState<Set<string>>(new Set())
  const [lines, setLines] = useState<EstimateLine[]>([{ item: '', part_type: 'plastic', amount_inr: 0 }])
  const [route, setRoute] = useState<Route>(parseHash)

  // Smart check: live preview of the official engine on the current draft.
  const [preview, setPreview] = useState<PreviewResponse | null>(null)
  const [previewBusy, setPreviewBusy] = useState(false)

  // Car photos: staged in the form, uploaded once the claim exists.
  const [photos, setPhotos] = useState<StagedPhoto[]>([])
  const [uploadedPhotos, setUploadedPhotos] = useState<ClaimPhoto[]>([])
  const [photoError, setPhotoError] = useState('')
  const fileInputRef = useRef<HTMLInputElement>(null)

  // Filing assistant chat (Level 3): grounded in the live draft via the API.
  const [chatOpen, setChatOpen] = useState(false)
  const [chatBusy, setChatBusy] = useState(false)
  const [chatQ, setChatQ] = useState('')
  const [chatMsgs, setChatMsgs] = useState<{ role: 'user' | 'bot'; text: string; suggestions?: string[] }[]>([
    {
      role: 'bot',
      text: "Hi! I'm your filing assistant 🤖 — I can see this form as you fill it. Ask me anything.",
      suggestions: ['What documents do I need?', 'How does the payout work?', 'Which garage should I pick?', 'Why this status?'],
    },
  ])
  const chatEndRef = useRef<HTMLDivElement>(null)

  // The draft exactly as it would be filed — shared by preview and assistant.
  function currentDraft() {
    return {
      policy_no: policyNo || undefined,
      claim_type: claimType,
      incident_date: incidentDate || undefined,
      reported_at: reportedAt ? (reportedAt.length === 16 ? `${reportedAt}:00` : reportedAt) : undefined,
      garage_id: garageId || undefined,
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
  }

  async function askAssistant(q: string) {
    const question = q.trim()
    if (!question || chatBusy) return
    setChatMsgs((prev) => [...prev, { role: 'user', text: question }])
    setChatQ('')
    setChatBusy(true)
    try {
      const res = await api<{ reply: string; suggestions: string[] }>('/api/assistant/filing', {
        method: 'POST',
        body: JSON.stringify({ question, draft: currentDraft() }),
      })
      setChatMsgs((prev) => [...prev, { role: 'bot', text: res.reply, suggestions: res.suggestions }])
    } catch {
      setChatMsgs((prev) => [...prev, { role: 'bot', text: 'I could not reach the claims brain just now — try again in a moment.' }])
    } finally {
      setChatBusy(false)
    }
  }

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ block: 'nearest' })
  }, [chatMsgs, chatBusy])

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

  // Live smart check: debounce, then run the draft through the real rules
  // engine via POST /api/claims/preview (read-only — nothing is filed).
  useEffect(() => {
    if (result) return
    if (!policyNo) {
      setPreview(null)
      return
    }
    setPreviewBusy(true)
    const t = setTimeout(async () => {
      try {
        const res = await api<PreviewResponse>('/api/claims/preview', {
          method: 'POST',
          body: JSON.stringify(currentDraft()),
        })
        setPreview(res)
      } catch {
        setPreview(null) // the form still works if the preview hiccups
      } finally {
        setPreviewBusy(false)
      }
    }, 400)
    return () => clearTimeout(t)
  }, [result, policyNo, claimType, incidentDate, reportedAt, garageId, description, validLicence, alcohol, commercial, cause, docs, lines])

  async function addPhoto(e: React.ChangeEvent<HTMLInputElement>) {
    setPhotoError('')
    const files = Array.from(e.target.files ?? [])
    e.target.value = '' // allow re-picking the same file
    const room = MAX_PHOTOS - photos.length
    if (room <= 0) {
      setPhotoError(`Up to ${MAX_PHOTOS} photos per claim.`)
      return
    }
    for (const file of files.slice(0, room)) {
      if (!file.type.startsWith('image/')) {
        setPhotoError('Only image files (JPG, PNG, HEIC exports…).')
        continue
      }
      try {
        const staged = await resizeImage(file)
        setPhotos((prev) => (prev.length >= MAX_PHOTOS ? prev : [...prev, staged]))
      } catch (err) {
        setPhotoError(err instanceof Error ? err.message : String(err))
      }
    }
    if (files.length > room) setPhotoError(`Only the first ${room} photo${room === 1 ? '' : 's'} added — max ${MAX_PHOTOS}.`)
  }

  function removePhoto(i: number) {
    setPhotos((prev) => prev.filter((_, idx) => idx !== i))
    setPhotoError('')
  }

  // Attach staged photos to the freshly filed claim. A failed upload never
  // blocks the claim itself — the customer can always send photos later.
  async function uploadPhotos(claimId: string): Promise<ClaimPhoto[]> {
    const uploaded: ClaimPhoto[] = []
    for (const p of photos) {
      try {
        uploaded.push(
          await api<ClaimPhoto>(`/api/claims/${encodeURIComponent(claimId)}/images`, {
            method: 'POST',
            body: JSON.stringify({ filename: p.filename, mime: p.mime, data_base64: p.data_base64 }),
          }),
        )
      } catch {
        /* keep the confirmation clean; ops can request photos via docs flow */
      }
    }
    return uploaded
  }

  function changeClaimType(type: ClaimType) {
    setClaimType(type)
    setDocs(new Set()) // start unchecked — the customer ticks what they actually have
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
      const res = await api<ClaimResponse>('/api/claims', { method: 'POST', body: JSON.stringify(currentDraft()) })
      const uploaded = photos.length ? await uploadPhotos(res.claim_id) : []
      setUploadedPhotos(uploaded)
      setPhotos([])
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
            photos={uploadedPhotos}
            onAnother={() => {
              setResult(null)
              setUploadedPhotos([])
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
        <div className="hero-inner">
          <div className="hero-copy">
            <p className="hero-eyebrow">Car insurance claims, minus the headache</p>
            <h1>
              Claim it in minutes.
              <br />
              Not days.
            </h1>
            <p className="hero-sub">
              No paperwork maze. No hold music. Tell us what happened, tick a short checklist, and watch your
              payout update in real time.
            </p>
            <a className="cta" href="#file-claim">
              Start my claim — it's free →
            </a>
            <ul className="trust-row">
              <li>⚡ 2-minute filing</li>
              <li>📸 Snap damage photos</li>
              <li>🔍 Live status tracking</li>
              <li>🤝 Real humans when it matters</li>
            </ul>
          </div>
          <div className="hero-visual">
            <HeroArt />
            <span className="float-chip chip-a">⚡ Fast-track approval</span>
            <span className="float-chip chip-b">💸 Live payout estimate</span>
          </div>
        </div>

        <ol className="steps">
          <li>
            <span className="step-tile t1">📝</span>
            <strong>Tell us what happened</strong>
            <small>About 2 minutes, no jargon</small>
          </li>
          <li>
            <span className="step-tile t2">📸</span>
            <strong>Add photos &amp; tick the checklist</strong>
            <small>Damage pics help the adjuster say yes</small>
          </li>
          <li>
            <span className="step-tile t3">💸</span>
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
            <legend>
              <span className="legend-icon li-car">🚗</span>Your car &amp; the incident
            </legend>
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
            <legend>
              <span className="legend-icon li-decl">✅</span>Quick declarations
            </legend>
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
            <legend>
              <span className="legend-icon li-docs">📄</span>Document checklist
            </legend>
            <p className="fieldset-hint">
              Just tick what you have on hand — this is a checklist, not an upload. You can send everything later.
            </p>
            {REQUIRED_DOCS[claimType].map((doc) => (
              <label className={`doc-check ${docs.has(doc) ? 'ticked' : ''}`} key={doc}>
                <input type="checkbox" checked={docs.has(doc)} onChange={() => toggleDoc(doc)} />
                <span className="doc-icon">{DOC_ICONS[doc] ?? '📄'}</span>
                <span className="doc-name">{doc.replaceAll('_', ' ')}</span>
                <span className="doc-state">{docs.has(doc) ? 'have it ✓' : 'missing'}</span>
              </label>
            ))}
          </fieldset>

          <fieldset>
            <legend>
              <span className="legend-icon li-photo">📸</span>Car photos <span className="legend-optional">(optional)</span>
            </legend>
            <p className="fieldset-hint">
              Snap the damage — up to {MAX_PHOTOS} photos travel with the claim straight to the adjuster.
            </p>
            <div className="photo-thumbs">
              {photos.map((p, i) => (
                <figure className="photo-thumb" key={i}>
                  <img src={p.data_url} alt={p.filename} />
                  <button type="button" className="photo-x" onClick={() => removePhoto(i)} aria-label={`Remove ${p.filename}`}>
                    ✕
                  </button>
                </figure>
              ))}
              {photos.length < MAX_PHOTOS && (
                <button type="button" className="photo-add" onClick={() => fileInputRef.current?.click()}>
                  <span aria-hidden="true">📷</span>
                  Add photo
                </button>
              )}
            </div>
            <input ref={fileInputRef} type="file" accept="image/*" multiple hidden onChange={addPhoto} />
            {photoError && <p className="photo-error">{photoError}</p>}
          </fieldset>

          <fieldset>
            <legend>
              <span className="legend-icon li-est">🧾</span>Repair estimate
            </legend>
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

          {policyNo && (
            <section className="smart-check" aria-live="polite">
              <header className="smart-head">
                <h3>
                  <span className="legend-icon li-spark">✨</span>Smart check
                </h3>
                {preview?.evaluation && (
                  <div className="smart-verdict">
                    <span className={`badge ${preview.evaluation.status.toLowerCase()}`}>
                      {preview.evaluation.status.replaceAll('_', ' ')}
                    </span>
                    <span className="smart-payout">
                      ₹{preview.evaluation.estimated_payable_inr.toLocaleString('en-IN')} projected
                    </span>
                  </div>
                )}
              </header>
              <p className="fieldset-hint">
                Live guidance from the same rules engine that will assess your claim{previewBusy ? ' — refreshing…' : '.'}
              </p>
              <ul className="rec-list">
                {(preview?.recommendations ?? []).map((r, i) => (
                  <li key={i} className={`rec ${r.level}`}>
                    <span className="rec-icon" aria-hidden="true">
                      {r.level === 'danger' ? '⛔' : r.level === 'warn' ? '⚠️' : r.level === 'ok' ? '✅' : '💡'}
                    </span>
                    <span>{r.message}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <button type="submit" className="submit" disabled={submitting}>
            {submitting ? 'Sending…' : 'File my claim — takes ~2 minutes'}
          </button>
          <p className="reassure">🔒 Your details stay private · 💬 Every update lands here · ⚡ Small claims are auto-approved</p>
        </form>
      </main>

      <button
        type="button"
        className={`chat-fab ${chatOpen ? 'open' : ''}`}
        onClick={() => setChatOpen((o) => !o)}
        aria-label="Filing assistant"
      >
        {chatOpen ? '✕' : '🤖'}
      </button>

      {chatOpen && (
        <section className="chat-panel" aria-label="Filing assistant">
          <header className="chat-head">
            <span>
              🤖 Filing assistant <em>grounded in your form</em>
            </span>
          </header>
          <div className="chat-msgs">
            {chatMsgs.map((m, i) => (
              <div key={i} className={`chat-msg ${m.role}`}>
                <p>{m.text}</p>
                {m.suggestions?.length ? (
                  <div className="chat-chips">
                    {m.suggestions.map((s) => (
                      <button key={s} type="button" onClick={() => askAssistant(s)}>
                        {s}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            ))}
            {chatBusy && (
              <div className="chat-msg bot">
                <p>…</p>
              </div>
            )}
            <div ref={chatEndRef} />
          </div>
          <form
            className="chat-input"
            onSubmit={(e) => {
              e.preventDefault()
              askAssistant(chatQ)
            }}
          >
            <input
              value={chatQ}
              onChange={(e) => setChatQ(e.target.value)}
              placeholder="Ask about documents, payout, garage…"
            />
            <button type="submit" disabled={chatBusy || !chatQ.trim()} aria-label="Send">
              ➤
            </button>
          </form>
        </section>
      )}

      <footer className="footer">ClaimDesk · ACKO Buildathon demo · synthetic data, not a real insurer</footer>
    </div>
  )
}
