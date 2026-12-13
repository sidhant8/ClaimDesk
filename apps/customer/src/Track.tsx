import { useCallback, useEffect, useState } from 'react'
import { api } from './api'
import type { ClaimDetail } from './types'
import { nextActionFor } from './copy'

const inr = (n: number) => `₹${n.toLocaleString('en-IN')}`

const OUTBOX_COPY: Record<string, { icon: string; title: string }> = {
  ACK: { icon: '📨', title: 'Confirmation sent' },
  DOCS_MISSING: { icon: '📄', title: 'Documents needed' },
  APPROVED: { icon: '✅', title: 'Approved!' },
  NCB_ADVISORY: { icon: '🧭', title: 'No-claim bonus heads-up' },
  REMINDER: { icon: '⏰', title: 'Friendly reminder sent' },
  AUTO_CLOSED: { icon: '🗂️', title: 'Claim auto-closed' },
}

type Entry = { at: string; icon: string; title: string; detail?: string }

function payloadDetail(template: string, payload: string | null): string | undefined {
  if (!payload) return undefined
  try {
    const p = JSON.parse(payload) as Record<string, unknown>
    if (template === 'DOCS_MISSING' && Array.isArray(p.missing_documents)) {
      return `Send us: ${(p.missing_documents as string[]).join(', ').replaceAll('_', ' ')}`
    }
    if (template === 'REMINDER' && Array.isArray(p.missing_documents)) {
      return `Still waiting for: ${(p.missing_documents as string[]).join(', ').replaceAll('_', ' ')}`
    }
    if (template === 'APPROVED' && typeof p.amount_inr === 'number') {
      return `${inr(p.amount_inr)} on its way to your bank account`
    }
    if (template === 'NCB_ADVISORY') {
      const bits: string[] = []
      if (typeof p.payout_inr === 'number') bits.push(`payout ${inr(p.payout_inr)}`)
      if (typeof p.ncb_at_stake_inr === 'number') bits.push(`no-claim bonus at stake ${inr(p.ncb_at_stake_inr)}`)
      return bits.join(' · ') || undefined
    }
  } catch {
    /* malformed payload — show the event without detail */
  }
  return undefined
}

// One story, newest first: filing, status changes, and every message we sent.
function buildTimeline(d: ClaimDetail): Entry[] {
  const entries: Entry[] = [{ at: d.reported_at, icon: '🎉', title: 'Claim received', detail: d.description || undefined }]

  const history = d.status_history ?? []
  if (history.length) {
    for (const h of history) {
      entries.push({
        at: h.at,
        icon: '🔄',
        title: `Status: ${h.from.replaceAll('_', ' ')} → ${h.to.replaceAll('_', ' ')}`,
        detail: h.note ? `“${h.note}” — Claims team` : 'Updated by our claims team',
      })
    }
  } else if (d.status_updated_at) {
    entries.push({
      at: d.status_updated_at,
      icon: '🔄',
      title: `Status: ${d.status.replaceAll('_', ' ')}`,
      detail: 'Updated by our claims team',
    })
  }

  for (const n of d.outbox) {
    if (n.template === 'SLA_BREACH') continue // internal ops alert — not customer-facing
    const copy = OUTBOX_COPY[n.template] ?? { icon: '🔔', title: n.template.replaceAll('_', ' ') }
    entries.push({ at: n.created_at, icon: copy.icon, title: copy.title, detail: payloadDetail(n.template, n.payload) })
  }

  return entries.sort((a, b) => (a.at < b.at ? 1 : -1))
}

type TrackState = 'idle' | 'loading' | 'found' | 'missing' | 'error'

export default function Track({ initialId }: { initialId: string }) {
  const [input, setInput] = useState(initialId)
  const [detail, setDetail] = useState<ClaimDetail | null>(null)
  const [state, setState] = useState<TrackState>('idle')
  const [error, setError] = useState('')

  const lookup = useCallback(async (raw: string) => {
    const cid = raw.trim().toUpperCase()
    if (!cid) return
    setState('loading')
    setError('')
    try {
      const d = await api<ClaimDetail>(`/api/claims/${encodeURIComponent(cid)}`)
      setDetail(d)
      setState('found')
    } catch (e) {
      setDetail(null)
      const msg = e instanceof Error ? e.message : String(e)
      if (msg.startsWith('404')) {
        setState('missing')
      } else {
        setState('error')
        setError(msg)
      }
    }
  }, [])

  useEffect(() => {
    if (initialId) {
      setInput(initialId)
      lookup(initialId)
    }
  }, [initialId, lookup])

  return (
    <>
      <header className="page-head">
        <h1 className="page-title">Track a claim</h1>
        <p className="page-sub">Every update from our claims team lands here the moment it happens.</p>
      </header>

      <form
        className="card track-form"
        onSubmit={(e) => {
          e.preventDefault()
          window.location.hash = input.trim() ? `#/track/${encodeURIComponent(input.trim().toUpperCase())}` : '#/track'
          lookup(input)
        }}
      >
        <label>
          Your claim ID
          <div className="track-row">
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="e.g. CL-0117"
              className="mono"
              required
            />
            <button type="submit" disabled={state === 'loading'}>
              {state === 'loading' ? 'Looking…' : 'Track my claim'}
            </button>
          </div>
        </label>
        <p className="fieldset-hint">It's in your confirmation — looks like CL-0117. Bookmark this page to check anytime.</p>
      </form>

      {state === 'missing' && (
        <div className="card notfound">
          <h2>We couldn't find that claim</h2>
          <p>
            Double-check the ID from your confirmation (it looks like <strong>CL-0117</strong>). Filed it just now?
            Give it a moment and try again.
          </p>
        </div>
      )}

      {state === 'error' && <p className="error">{error}</p>}

      {state === 'found' && detail && (
        <section className="card track-result">
          <div className="track-head">
            <div>
              <h2>
                Claim <span className="mono">{detail.claim_id}</span>
              </h2>
              <p className="sub">
                {detail.policy
                  ? `Hi ${detail.policy.holder_first_name} — here's the latest on your ${detail.policy.vehicle.make_model} (${detail.policy.vehicle.reg_no}).`
                  : `Filed for policy ${detail.policy_no} · ${detail.claim_type} · incident ${detail.incident_date}`}
              </p>
            </div>
            <span className={`badge ${detail.status.toLowerCase()}`}>{detail.status.replaceAll('_', ' ')}</span>
          </div>

          <div className="payout-banner">
            <span>Estimated payout</span>
            <strong>
              {inr(detail.evaluation?.estimated_payable_inr ?? detail.approved_amount_inr ?? 0)}
            </strong>
          </div>

          <div className="next-step">
            <h3>What happens next</h3>
            <p>{nextActionFor(detail.status, detail.evaluation?.missing_documents ?? [])}</p>
          </div>

          {detail.status === 'DOCS_PENDING' && !!detail.evaluation?.missing_documents.length && (
            <ul className="docs-needed">
              {detail.evaluation.missing_documents.map((doc) => (
                <li key={doc}>{doc.replaceAll('_', ' ')}</li>
              ))}
            </ul>
          )}

          <div className="track-actions">
            <button type="button" className="ghost" onClick={() => lookup(detail.claim_id)}>
              ↻ Refresh status
            </button>
          </div>

          <h3 className="journey-title">Journey so far</h3>
          <ul className="journey">
            {buildTimeline(detail).map((e, i) => (
              <li key={i}>
                <span className="j-icon">{e.icon}</span>
                <div>
                  <p className="j-title">{e.title}</p>
                  {e.detail && <p className="j-detail">{e.detail}</p>}
                  <p className="j-at">{e.at.replaceAll('T', ' · ')}</p>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  )
}
