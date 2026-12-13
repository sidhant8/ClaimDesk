// Find a garage — the network list behind the filing form's garage picker.
// Read-only: GET /api/garages.

import { useEffect, useMemo, useState } from 'react'
import { api } from './api'
import type { Garage } from './types'

export default function Garages() {
  const [garages, setGarages] = useState<Garage[]>([])
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')

  useEffect(() => {
    api<{ garages: Garage[] }>('/api/garages')
      .then((r) => setGarages(r.garages))
      .catch((e) => setError(String(e)))
  }, [])

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return garages
    return garages.filter((g) => `${g.name} ${g.city}`.toLowerCase().includes(q))
  }, [garages, query])

  return (
    <>
      <header className="page-head">
        <h1 className="page-title">Find a garage</h1>
        <p className="page-sub">
          Network garages settle cashless — we pay them directly. Anywhere else, you pay first and we reimburse the
          approved amount.
        </p>
      </header>

      {error && <p className="error">{error}</p>}

      <div className="toolbar">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search by name or city…"
          aria-label="Search garages"
        />
        <span className="count">
          {shown.length} of {garages.length} garages
        </span>
      </div>

      {!!shown.length && (
        <div className="table" role="table" aria-label="Garage network">
          <div className="table-head" role="row">
            <span>Garage</span>
            <span>City</span>
            <span>Settlement</span>
          </div>
          {shown.map((g) => (
            <div className="garage-row" key={g.garage_id} role="row">
              <span className="garage-name">{g.name}</span>
              <span className="garage-city">{g.city}</span>
              <span className={`tag mint ${g.network ? 'on' : ''}`}>{g.network ? 'Cashless network' : 'Reimbursement'}</span>
            </div>
          ))}
        </div>
      )}

      {!shown.length && !error && <p className="empty-note">No garages match “{query}”.</p>}
    </>
  )
}
