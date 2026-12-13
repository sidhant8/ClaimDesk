// My policies — coverage at a glance, with the claims filed under each policy.
// Uses only existing read-only endpoints: GET /api/policies + GET /api/claims.

import { useEffect, useState } from 'react'
import { api } from './api'
import type { Policy } from './types'

type ClaimRow = {
  claim_id: string
  policy_no: string
  claim_type: string
  status: string
  estimated_payable_inr: number | null
}

const inr = (n: number) => `₹${n.toLocaleString('en-IN')}`

export default function Policies() {
  const [policies, setPolicies] = useState<Policy[]>([])
  const [claims, setClaims] = useState<ClaimRow[]>([])
  const [error, setError] = useState('')

  useEffect(() => {
    api<{ policies: Policy[] }>('/api/policies')
      .then((r) => setPolicies(r.policies))
      .catch((e) => setError(String(e)))
    api<{ claims: ClaimRow[] }>('/api/claims')
      .then((r) => setClaims(r.claims))
      .catch(() => setClaims([])) // claims-per-policy is a bonus; the cards still render
  }, [])

  const claimsFor = (policyNo: string) => claims.filter((c) => c.policy_no === policyNo)

  return (
    <>
      <header className="page-head">
        <h1 className="page-title">My policies</h1>
        <p className="page-sub">
          What each car is covered for, and what has been claimed under it. Tap a claim to open its live tracking
          page.
        </p>
      </header>

      {error && <p className="error">{error}</p>}

      <div className="policy-grid">
        {policies.map((p) => {
          const rows = claimsFor(p.policy_no)
          return (
            <section className="policy-card" key={p.policy_no}>
              <div className="policy-top">
                <span className="mono">{p.policy_no}</span>
                <span className="policy-holder">
                  {p.holder_first_name} · {p.city}
                </span>
              </div>

              <div className="tag-row">
                <span className="tag">{p.vehicle.make_model}</span>
                <span className="tag">{p.vehicle.reg_no}</span>
                {p.zero_dep_addon && <span className="tag on">Zero dep add-on</span>}
                <span className={`tag ${p.ncb_percent > 0 ? '' : 'on'}`}>NCB {p.ncb_percent}%</span>
              </div>

              <dl className="kv">
                <dt>IDV</dt>
                <dd>{inr(p.idv_inr)}</dd>
                <dt>Cover period</dt>
                <dd>
                  {p.start_date} → {p.end_date}
                </dd>
                <dt>OD premium</dt>
                <dd>{inr(p.base_od_premium_inr)}</dd>
              </dl>

              {rows.length > 0 ? (
                <div className="claim-rows">
                  <h3>
                    {rows.length} claim{rows.length === 1 ? '' : 's'}
                  </h3>
                  {rows.map((c) => (
                    <a className="claim-row" key={c.claim_id} href={`#/track/${encodeURIComponent(c.claim_id)}`}>
                      <span className="mono">{c.claim_id}</span>
                      <span className="grow">{c.claim_type}</span>
                      <span className={`badge ${c.status.toLowerCase()}`}>{c.status.replaceAll('_', ' ')}</span>
                      {typeof c.estimated_payable_inr === 'number' && (
                        <span className="amount">{inr(c.estimated_payable_inr)}</span>
                      )}
                    </a>
                  ))}
                </div>
              ) : (
                <p className="policy-empty">No claims filed under this policy.</p>
              )}
            </section>
          )
        })}
      </div>

      {!policies.length && !error && <p className="empty-note">Loading policies…</p>}
    </>
  )
}
