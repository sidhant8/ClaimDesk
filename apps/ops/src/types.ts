// Shapes returned by the ClaimDesk API (server/main.py).

export type QueueClaim = {
  claim_id: string
  policy_no: string
  claim_type: string
  incident_date: string
  reported_at: string
  garage_id: string | null
  status: string
  estimated_payable_inr: number | null
  flags: string[]
  source: 'seed' | 'customer'
}

export type EstimateLine = { item: string; part_type: string; amount_inr: number }

export type StatusChange = { from: string; to: string; at: string; actor: string; note: string }

export type OutboxRow = { template: string; payload: string | null; created_at: string }
export type AuditRow = { actor: string; action: string; note: string | null; created_at: string }

// GET /api/claims/{id} — full claim data plus outbox and audit trail.
export type ClaimDetail = {
  claim_id: string
  policy_no: string
  claim_type: string
  incident_date: string
  reported_at: string
  garage_id?: string | null
  description?: string
  declarations?: {
    driver_had_valid_licence: boolean
    alcohol_involved: boolean
    commercial_use: boolean
    cause: string
  }
  documents_submitted?: string[]
  estimate?: EstimateLine[]
  status: string
  status_updated_at?: string | null
  reminders_sent?: number
  last_reminder_at?: string | null
  approved_amount_inr?: number | null
  evaluation?: {
    status: string
    flags: string[]
    estimated_payable_inr: number
    missing_documents: string[]
    notifications: string[]
  }
  status_history?: StatusChange[]
  outbox: OutboxRow[]
  audit: AuditRow[]
  photos?: ClaimPhoto[]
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

export type UpdateResult = {
  claim_id: string
  previous_status: string
  status: string
  status_updated_at: string
  notification: string | null
}
