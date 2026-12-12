// Shapes returned by the ClaimDesk API (server/main.py).

export type Policy = {
  policy_no: string
  holder_first_name: string
  city: string
  vehicle: { make_model: string; reg_no: string; first_registration_date: string }
  idv_inr: number
  start_date: string
  end_date: string
  zero_dep_addon: boolean
  ncb_percent: number
  base_od_premium_inr: number
}

export type Garage = { garage_id: string; name: string; city: string; network: boolean }

export type PolicySummary = {
  holder_first_name: string
  city: string
  vehicle: { make_model: string; reg_no: string; first_registration_date: string }
}

// GET /api/claims/{id} — what the tracking page renders (customer-visible fields).
export type ClaimDetail = {
  claim_id: string
  policy_no: string
  claim_type: string
  incident_date: string
  reported_at: string
  garage_id?: string | null
  description?: string
  status: string
  status_updated_at?: string | null
  approved_amount_inr?: number | null
  evaluation?: {
    status: string
    flags: string[]
    estimated_payable_inr: number
    missing_documents: string[]
    notifications: string[]
  }
  status_history?: { from: string; to: string; at: string; actor: string; note: string }[]
  outbox: { template: string; payload: string | null; created_at: string }[]
  audit: { actor: string; action: string; note: string | null; created_at: string }[]
  photos?: ClaimPhoto[]
  policy?: PolicySummary
}

// Car photo attached to a claim (additive image feature).
export type ClaimPhoto = {
  id: number
  claim_id: string
  filename: string
  mime: string
  size_bytes: number
  created_at: string
  data_url: string
}

// POST /api/claims/preview — live smart-check for the filing form.
export type Recommendation = {
  field: string
  level: 'danger' | 'warn' | 'info' | 'ok'
  message: string
}

export type PreviewResponse = {
  policy_found: boolean
  evaluation: {
    status: string
    flags: string[]
    estimated_payable_inr: number
    missing_documents: string[]
    notifications: string[]
  } | null
  recommendations: Recommendation[]
}

export type ClaimType = 'accident' | 'theft' | 'flood' | 'glass'

export type EstimateLine = { item: string; part_type: string; amount_inr: number }

// Body for POST /api/claims — same shape as the kit's practice_claims.json.
export type ClaimInput = {
  policy_no: string
  claim_type: ClaimType
  incident_date: string
  reported_at: string
  garage_id: string
  description: string
  declarations: {
    driver_had_valid_licence: boolean
    alcohol_involved: boolean
    commercial_use: boolean
    cause: string
  }
  documents_submitted: string[]
  estimate: EstimateLine[]
}

// Part C contract response.
export type ClaimResponse = {
  claim_id: string
  status: string
  flags: string[]
  estimated_payable_inr: number
  missing_documents: string[]
  notifications: string[]
}
