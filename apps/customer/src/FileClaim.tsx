import { useEffect, useRef, useState } from 'react'
import { api } from './api'
import type { ClaimPhoto, ClaimResponse, ClaimType, EstimateLine, Garage, Policy, PreviewResponse } from './types'
import { NEXT_STEPS } from './copy'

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

// ---------- voice dictation ----------
// The customer speaks the issue; the browser's speech recognition turns the
// audio into text that fills the "What happened?" description. Fully
// client-side — no backend changes, no audio stored by the app.

type SpeechResultLike = { isFinal: boolean; 0: { transcript: string } }

interface SpeechRecognitionLike {
  lang: string
  continuous: boolean
  interimResults: boolean
  start(): void
  stop(): void
  abort(): void
  onresult: ((event: { resultIndex: number; results: ArrayLike<SpeechResultLike> }) => void) | null
  onerror: ((event: { error: string }) => void) | null
  onend: (() => void) | null
}

// Detected once at load; null in browsers without speech recognition (Firefox).
const SpeechRecognitionImpl: (new () => SpeechRecognitionLike) | null =
  typeof window === 'undefined'
    ? null
    : (window as unknown as {
        SpeechRecognition?: new () => SpeechRecognitionLike
        webkitSpeechRecognition?: new () => SpeechRecognitionLike
      }).SpeechRecognition ??
      (window as unknown as { webkitSpeechRecognition?: new () => SpeechRecognitionLike }).webkitSpeechRecognition ??
      null

// ---------- spoken-text parsing ----------
// Turns natural phrases from the transcript into form values. Deliberately
// conservative: a column is only auto-filled when the customer left it at
// its default/empty state, so voice never overwrites a deliberate choice.

const NUM_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60,
  seventy: 70, eighty: 80, ninety: 90,
}

const MULT_WORDS: Record<string, number> = { hundred: 100, thousand: 1000, lakh: 100000, lac: 100000 }

// "twenty five thousand" → 25000. Needs a multiplier word so stray "one day"
// never becomes ₹1.
function spokenWordAmount(run: string[]): number | null {
  if (!run.some((w) => w in MULT_WORDS)) return null
  let total = 0
  let current = 0
  for (const w of run) {
    if (w === 'and') continue
    const n = NUM_WORDS[w]
    const m = MULT_WORDS[w]
    if (n !== undefined) current += n
    else if (m === 100) current = (current || 1) * 100
    else if (m !== undefined) {
      total += (current || 1) * m
      current = 0
    }
  }
  const value = total + current
  return value >= 100 ? value : null
}

function parseAmount(text: string): number | null {
  // "25k" / "1.5 lakh" / "twenty five thousand"
  const k = /(?:₹\s*)?(\d+(?:\.\d+)?)\s*(k|thousand|lakh|lac)\b/.exec(text)
  if (k) {
    const v = parseFloat(k[1].replace(/,/g, '')) * (k[2] === 'lakh' || k[2] === 'lac' ? 1e5 : 1e3)
    if (v > 0) return Math.round(v)
  }
  // "₹25,000" / "25000 rupees"
  const rupees = /(?:₹|rs\.?|rupees)\s*(\d[\d,]*)/.exec(text)
  if (rupees) {
    const v = parseFloat(rupees[1].replace(/,/g, ''))
    if (v >= 50) return Math.round(v)
  }
  // bare number runs spoken as words
  let run: string[] = []
  for (const tok of [...text.split(/[^a-z]+/).filter(Boolean), '.']) {
    if (tok in NUM_WORDS || tok in MULT_WORDS || tok === 'and') {
      run.push(tok)
      continue
    }
    const v = spokenWordAmount(run)
    if (v) return v
    run = []
  }
  return null
}

const PART_WORDS =
  /\b(bumper|bonnet|hood|windshield|windscreen|door|fender|headlight|tail ?light|mirror|tyre|tire|panel|grille|engine)\b/

function partTypeFor(part: string): string {
  if (part === 'windshield' || part === 'windscreen') return 'glass'
  if (part === 'tyre' || part === 'tire') return 'rubber'
  if (part === 'bonnet' || part === 'door' || part === 'fender' || part === 'panel') return 'metal'
  return 'plastic'
}

// People say dates in many shapes: "yesterday", "on the 5th", "5th December",
// "December 5", "05/12/2026", "three days ago", "last week". Cover them all —
// claims are always in the past, so ambiguous dates resolve backwards.

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']

const MONTH_ABBR: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11,
}

const ORDINAL_WORDS: Record<string, number> = {
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10,
  eleventh: 11, twelfth: 12, thirteenth: 13, fourteenth: 14, fifteenth: 15, sixteenth: 16, seventeenth: 17,
  eighteenth: 18, nineteenth: 19, twentieth: 20, 'twenty first': 21, 'twenty second': 22, 'twenty third': 23,
  'twenty fourth': 24, 'twenty fifth': 25, 'twenty sixth': 26, 'twenty seventh': 27, 'twenty eighth': 28,
  'twenty ninth': 29, thirtieth: 30, 'thirty first': 31,
}

// Longest alternatives first, so "twenty first" wins over "twenty".
const ORDINAL_RE = new RegExp(
  `\\bon (?:the )?(${Object.keys(ORDINAL_WORDS).sort((a, b) => b.length - a.length).join('|')})\\b`,
)

function monthFrom(word: string): number | null {
  if (word in MONTH_ABBR) return MONTH_ABBR[word]
  const i = MONTHS.indexOf(word)
  return i
}

// Build an ISO date, defaulting the year so the date never lands in the future.
function isoFrom(year: number, month: number, day: number): string | null {
  if (day < 1 || day > 31 || month < 0 || month > 11) return null
  const pad = (n: number) => String(n).padStart(2, '0')
  const today = new Date()
  // No year spoken → assume this year; new Date(0, …) would mean 1900!
  let y = year || today.getFullYear()
  if (!year && new Date(y, month, day) > today) y -= 1 // spoken dates are past
  return `${y}-${pad(month + 1)}-${pad(day)}`
}

function parseSpokenDate(text: string): string | null {
  const pad = (n: number) => String(n).padStart(2, '0')
  const today = new Date()
  const rel = (days: number) => {
    const d = new Date(today)
    d.setDate(d.getDate() - days)
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
  }

  // Explicit ISO "2026-12-05"
  const iso = /\b(\d{4}-\d{2}-\d{2})\b/.exec(text)
  if (iso) return iso[1]

  // "5 december 2026" / "5th of december" / "december 5th, 2026"
  const dm = /\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([a-z]{3,9})\b(?:\s*,?\s*(\d{4}))?/.exec(text)
  if (dm) {
    const m = monthFrom(dm[2])
    if (m !== null) {
      const d = isoFrom(dm[3] ? Number(dm[3]) : 0, m, Number(dm[1]))
      if (d) return d
    }
  }
  const md = /\b([a-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?\b(?:\s*,?\s*(\d{4}))?/.exec(text)
  if (md) {
    const m = monthFrom(md[1])
    if (m !== null) {
      const d = isoFrom(md[3] ? Number(md[3]) : 0, m, Number(md[2]))
      if (d) return d
    }
  }

  // "05/12/2026" or "5-12-26" — Indian format puts the day first
  const slash = /\b(\d{1,2})[/](\d{1,2})(?:[/](\d{2,4}))?\b/.exec(text)
  if (slash) {
    let day = Number(slash[1])
    let mon = Number(slash[2]) - 1
    if (day <= 12 && mon > 11) {
      ;[day, mon] = [mon + 1, day - 1] // it was month-first (US style)
    }
    let year = slash[3] ? Number(slash[3]) : 0
    if (year && year < 100) year += 2000
    const d = isoFrom(year, mon, day)
    if (d) return d
  }

  // "on the 5th" / "on the twenty fifth" — day of the current (or previous) month
  const onNth = /\bon (?:the )?(\d{1,2})(?:st|nd|rd|th)\b/.exec(text)
  if (onNth) {
    const d = isoFrom(0, today.getMonth(), Number(onNth[1]))
    if (d) return d
  }
  const ord = ORDINAL_RE.exec(text)
  if (ord) {
    const d = isoFrom(0, today.getMonth(), ORDINAL_WORDS[ord[1]])
    if (d) return d
  }

  // Relative phrases
  if (/\btoday\b|\bthis (?:morning|afternoon|evening)\b/.test(text)) return rel(0)
  if (/day before yesterday/.test(text)) return rel(2)
  if (/\byesterday\b|\blast night\b/.test(text)) return rel(1)
  if (/\blast week\b/.test(text)) return rel(7)
  if (/\blast month\b/.test(text)) return rel(30)
  const weeksAgo = /\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s+weeks?\s+ago\b/.exec(text)
  if (weeksAgo) {
    const n = Number(weeksAgo[1]) || NUM_WORDS[weeksAgo[1]] || 0
    if (n > 0) return rel(n * 7)
  }
  const daysAgo = /\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten)\s+days?\s+ago\b/.exec(text)
  if (daysAgo) {
    const n = Number(daysAgo[1]) || NUM_WORDS[daysAgo[1]] || 0
    if (n > 0) return rel(n)
  }

  // "on monday" / "last friday" — most recent past occurrence
  const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
  const hit = weekdays.findIndex((w) => new RegExp(`\\b${w}\\b`).test(text))
  if (hit >= 0) {
    const back = (today.getDay() - hit + 7) % 7 || 7
    return rel(back)
  }
  return null
}

// Claim-type hints, specific before generic.
const TYPE_HINTS: [RegExp, ClaimType][] = [
  [/\b(theft|stolen|stole|thief|snatched|break-?in)\b/, 'theft'],
  [/\b(flood|waterlog(?:ged)?|inundat|heavy rain|monsoon|submerged)\b/, 'flood'],
  [/\b(windshield|windscreen)\b/, 'glass'],
  [/\b(accident|crash|collide|collision|hit|rammed|bump|scrape|scratch|dent|overturn)\b/, 'accident'],
]

// Cause hints (the M-6 exclusions the engine cares about).
const CAUSE_HINTS: [RegExp, string][] = [
  [/\b(mechanical|engine (?:failure|problem|issue)|broke down|breakdown)\b/, 'mechanical_breakdown'],
  [/\bwear(?:\s*(?:&|and)\s*tear)?\b|\bold (?:car|engine|parts)\b/, 'wear_and_tear'],
  [/\b(fire|caught fire|burnt|burned)\b/, 'fire'],
]

// Drafts the optional brief summary from the transcript: what happened,
// which part, how much, when. Falls back to the first spoken sentence.
function buildSummary(text: string): string {
  const t = ` ${text.toLowerCase()} `
  const bits: string[] = []
  const type = TYPE_HINTS.find(([re]) => re.test(t))?.[1]
  if (type) bits.push(`${type[0].toUpperCase()}${type.slice(1)} reported`)
  const part = PART_WORDS.exec(t)?.[0]
  const amount = parseAmount(t)
  const date = parseSpokenDate(t)
  if (part) bits.push(`damage to the ${part}`)
  else if (!type) bits.push('Vehicle damage reported')
  if (amount) bits.push(`estimated repair ₹${amount.toLocaleString('en-IN')}`)
  if (date) bits.push(`occurred ${date}`)
  if (!bits.length) {
    const first = text.trim().split(/[.!?]\s+|\s*$/)[0] ?? text.trim()
    const trimmed = first.trim()
    return trimmed.length > 160 ? `${trimmed.slice(0, 157).trimEnd()}…` : trimmed
  }
  return `${bits.join('; ')}.`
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

function nowLocalMinutes(): string {
  // datetime-local value, second precision added on submit.
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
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
        <dd>{result.missing_documents.length ? result.missing_documents.join(', ') : 'None — all set'}</dd>
        <dt>Flags</dt>
        <dd>{result.flags.length ? result.flags.join(', ').replaceAll('_', ' ') : 'None'}</dd>
      </dl>

      {photos.length > 0 && (
        <div className="photo-strip">
          <p className="photo-strip-label">
            {photos.length === 1 ? 'Photo attached' : `${photos.length} photos attached`}
          </p>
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

export default function FileClaim() {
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

  // Smart check: live preview of the official engine on the current draft.
  const [preview, setPreview] = useState<PreviewResponse | null>(null)
  const [previewBusy, setPreviewBusy] = useState(false)

  // Car photos: staged in the form, uploaded once the claim exists.
  const [photos, setPhotos] = useState<StagedPhoto[]>([])
  const [uploadedPhotos, setUploadedPhotos] = useState<ClaimPhoto[]>([])
  const [photoError, setPhotoError] = useState('')
  const fileInputRef = useRef<HTMLInputElement>(null)

  // Voice dictation: live transcription state for the issue description.
  const [listening, setListening] = useState(false)
  const [interim, setInterim] = useState('')
  const [voiceError, setVoiceError] = useState('')
  const [voiceFilled, setVoiceFilled] = useState<string[]>([])
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null)
  const shouldListenRef = useRef(false)
  const sessionRef = useRef('')
  const interimRef = useRef('')

  // Optional brief summary: auto-drafted while the customer speaks, or
  // written by hand. summaryEditedRef stops auto-drafting the moment the
  // customer types their own words.
  const [summary, setSummary] = useState('')
  const [summaryFromVoice, setSummaryFromVoice] = useState(false)
  const summaryEditedRef = useRef(false)
  // Latest values of the voice-fillable columns, readable from recognition
  // callbacks without re-attaching handlers on every keystroke.
  const draftRef = useRef({ claimType, cause, incidentDate, lines })

  // Filing assistant chat: grounded in the live draft via the API.
  const [chatOpen, setChatOpen] = useState(false)
  const [chatBusy, setChatBusy] = useState(false)
  const [chatQ, setChatQ] = useState('')
  const [chatMsgs, setChatMsgs] = useState<{ role: 'user' | 'bot'; text: string; suggestions?: string[] }[]>([
    {
      role: 'bot',
      text: "Hi! I'm your filing assistant — I can see this form as you fill it. Ask me anything.",
      suggestions: ['What documents do I need?', 'How does the payout work?', 'Which garage should I pick?', 'Why this status?'],
    },
  ])
  const chatEndRef = useRef<HTMLDivElement>(null)

  // The draft exactly as it would be filed — shared by preview and assistant.
  // The optional brief summary travels at the top of the description (the
  // contract has no separate field; ops reads it first in the timeline).
  function currentDraft() {
    const desc = summary.trim() ? `Summary: ${summary.trim()}\n\n${description}` : description
    return {
      policy_no: policyNo || undefined,
      claim_type: claimType,
      incident_date: incidentDate || undefined,
      reported_at: reportedAt ? (reportedAt.length === 16 ? `${reportedAt}:00` : reportedAt) : undefined,
      garage_id: garageId || undefined,
      description: desc,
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
    api<{ policies: Policy[] }>('/api/policies').then((r) => setPolicies(r.policies)).catch((e) => setError(String(e)))
    api<{ garages: Garage[] }>('/api/garages').then((r) => setGarages(r.garages)).catch((e) => setError(String(e)))
  }, [])

  // Keep the voice parser's view of the untouched columns current.
  useEffect(() => {
    draftRef.current = { claimType, cause, incidentDate, lines }
  }, [claimType, cause, incidentDate, lines])

  // Release the microphone if the page unmounts mid-dictation.
  useEffect(() => {
    return () => {
      shouldListenRef.current = false
      recognitionRef.current?.abort()
    }
  }, [])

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

  // ---------- voice dictation ----------
  // Final phrases land in the description as they are spoken. Chrome ends
  // the recognition session roughly every minute or after a pause, so while
  // the customer means to keep talking we restart it automatically. When
  // they stop, the transcript is also parsed to fill the other required
  // columns (claim type, cause, incident date, repair estimate).
  function startVoice() {
    if (!SpeechRecognitionImpl || listening) return
    setVoiceError('')
    setVoiceFilled([])
    sessionRef.current = ''
    interimRef.current = ''
    summaryEditedRef.current = false // a fresh dictation may draft the summary again
    shouldListenRef.current = true
    const rec = new SpeechRecognitionImpl()
    rec.lang = 'en-IN'
    rec.continuous = true
    rec.interimResults = true
    rec.onresult = (event) => {
      let finalChunk = ''
      let live = ''
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const r = event.results[i]
        if (r.isFinal) finalChunk += r[0].transcript
        else live += r[0].transcript
      }
      if (finalChunk) {
        const chunk = finalChunk.trim()
        sessionRef.current += ` ${chunk}`
        setDescription((prev) => {
          const base = prev.trimEnd()
          return base ? `${base} ${chunk}` : chunk
        })
        applyVoiceFields(chunk) // fill columns as the words land
        if (!summaryEditedRef.current) {
          setSummary(buildSummary(sessionRef.current.trim()))
          setSummaryFromVoice(true)
        }
      }
      interimRef.current = live
      setInterim(live)
    }
    rec.onerror = (event) => {
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        shouldListenRef.current = false
        setVoiceError('Microphone is blocked — allow mic access in the browser, then try again.')
      } else if (event.error === 'network') {
        shouldListenRef.current = false
        setVoiceError('Voice input needs an internet connection — typing works offline.')
      } else if (event.error === 'no-speech') {
        setVoiceError('Heard nothing — tap the mic and describe it once more.')
      } else if (event.error !== 'aborted') {
        setVoiceError('Voice input hiccupped — typing still works fine.')
      }
    }
    rec.onend = () => {
      setInterim('')
      interimRef.current = ''
      if (shouldListenRef.current) {
        try {
          rec.start() // Chrome pauses periodically — resume the session
          return
        } catch {
          shouldListenRef.current = false
        }
      }
      setListening(false)
      const text = sessionRef.current.trim()
      sessionRef.current = ''
      if (text) {
        applyVoiceFields(text) // safety net over the whole transcript
        if (!summaryEditedRef.current) {
          setSummary(buildSummary(text))
          setSummaryFromVoice(true)
        }
      }
    }
    recognitionRef.current = rec
    try {
      rec.start()
      setListening(true)
    } catch {
      setVoiceError('Could not start the microphone — check that nothing else is using it.')
    }
  }

  function stopVoice() {
    shouldListenRef.current = false
    recognitionRef.current?.stop()
  }

  // Fill the untouched required columns from the transcript: claim type,
  // cause, incident date and the first repair-estimate line. A column is
  // only filled while it still holds its default/empty value, so explicit
  // customer choices always win. Returns chips of what changed.
  function applyVoiceFields(text: string) {
    const t = ` ${text.toLowerCase()} `
    const filled: string[] = []
    const { claimType: ct, cause: cs, incidentDate: id, lines: ls } = draftRef.current
    const untouched = ct === 'accident' && cs === 'collision'
    if (untouched) {
      const type = TYPE_HINTS.find(([re]) => re.test(t))
      if (type) {
        setClaimType(type[1])
        setCause(type[1] === 'accident' ? 'collision' : type[1])
        filled.push(type[1])
      }
      const c = CAUSE_HINTS.find(([re]) => re.test(t))
      if (c) {
        setCause(c[1])
        filled.push(c[1].replaceAll('_', ' '))
      }
    }
    if (!id) {
      const dt = parseSpokenDate(t)
      if (dt) {
        setIncidentDate(dt)
        filled.push(dt)
      }
    }
    const amount = parseAmount(t)
    const part = PART_WORDS.exec(t)?.[0]
    const firstLineEmpty = ls.length === 1 && !ls[0].item && !ls[0].amount_inr
    if (amount && firstLineEmpty) {
      setLines([{ item: part ?? '', part_type: partTypeFor(part ?? ''), amount_inr: amount }])
      filled.push(`₹${amount.toLocaleString('en-IN')}${part ? ` ${part}` : ''}`)
    }
    if (filled.length) setVoiceFilled((prev) => [...prev, ...filled])
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    shouldListenRef.current = false
    sessionRef.current = '' // no voice parsing after the claim is filed
    recognitionRef.current?.abort() // never leave the mic hot past filing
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

  function reset() {
    setResult(null)
    setUploadedPhotos([])
    setPolicyNo('')
    setClaimType('accident')
    setIncidentDate('')
    setReportedAt(nowLocalMinutes())
    setGarageId('')
    setDescription('')
    setSummary('')
    setSummaryFromVoice(false)
    summaryEditedRef.current = false
    setValidLicence(true)
    setAlcohol(false)
    setCommercial(false)
    setCause('collision')
    setDocs(new Set())
    setLines([{ item: '', part_type: 'plastic', amount_inr: 0 }])
    window.scrollTo({ top: 0 })
  }

  if (result) {
    return (
      <>
        <Confirmation
          result={result}
          photos={uploadedPhotos}
          onAnother={reset}
          onTrack={(claimId) => {
            window.location.hash = `#/track/${encodeURIComponent(claimId)}`
          }}
        />
        {chatOpen && (
          <section className="chat-panel" aria-label="Filing assistant">
            <header className="chat-head">
              <span>
                Filing assistant <em>grounded in your claim</em>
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
              <input value={chatQ} onChange={(e) => setChatQ(e.target.value)} placeholder="Ask about documents, payout, garage…" />
              <button type="submit" disabled={chatBusy || !chatQ.trim()} aria-label="Send">
                ➤
              </button>
            </form>
          </section>
        )}
        <button type="button" className={`chat-fab ${chatOpen ? 'open' : ''}`} onClick={() => setChatOpen((o) => !o)} aria-label="Filing assistant">
          {chatOpen ? '✕' : '🤖'}
        </button>
      </>
    )
  }

  return (
    <>
      <header className="page-head">
        <h1 className="form-title">File a claim</h1>
        <p className="form-sub">Rough details are perfectly fine — we fine-tune everything with the garage later.</p>
      </header>

      {error && <p className="error">{error}</p>}

      <form className="card" onSubmit={submit}>
        <fieldset>
          <legend>Your car &amp; the incident</legend>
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
                <input type="radio" name="claim_type" value={t} checked={claimType === t} onChange={() => changeClaimType(t)} />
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
                  {g.name} ({g.city}){g.network ? ' — network, cashless' : ' — pay & get reimbursed'}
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

          <div className="desc-head">
            <label htmlFor="what-happened">What happened?</label>
            {SpeechRecognitionImpl && (
              <button
                type="button"
                className={`voice-btn ${listening ? 'live' : ''}`}
                onClick={listening ? stopVoice : startVoice}
                aria-pressed={listening}
              >
                {listening ? '⏹ Stop' : '🎙 Speak it'}
              </button>
            )}
          </div>
          <textarea
            id="what-happened"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={3}
            placeholder="In your own words — e.g. 'Bumper scraped while parking at the mall'"
            required
          />
          {(listening || interim) && (
            <div className="voice-live" role="status" aria-live="polite">
              <span className="voice-dot" aria-hidden="true" />
              <span>{interim || 'Listening… describe what happened in your own words'}</span>
            </div>
          )}
          {voiceError && (
            <p className="voice-error" role="alert">
              {voiceError}
            </p>
          )}
          {voiceFilled.length > 0 && (
            <div className="voice-filled" role="status">
              <span className="voice-filled-label">Filled from your voice:</span>
              {voiceFilled.map((f, i) => (
                <span key={`${f}-${i}`} className="voice-chip">
                  {f}
                </span>
              ))}
            </div>
          )}
          {!SpeechRecognitionImpl && (
            <p className="voice-hint">
              Voice input needs Chrome, Edge or Safari — typing works everywhere.
            </p>
          )}
        </fieldset>

        <fieldset>
          <legend>
            Brief summary <span className="legend-optional">optional</span>
          </legend>
          <p className="fieldset-hint">
            Two lines the claims team reads first. Speak your issue above and we draft it for you — or write your own.
          </p>
          <textarea
            value={summary}
            onChange={(e) => {
              setSummary(e.target.value)
              summaryEditedRef.current = true
              setSummaryFromVoice(false) // their own words now — drop the drafted hint
            }}
            rows={2}
            maxLength={280}
            placeholder="e.g. Accident reported — damage to the bumper, estimated repair ₹25,000, occurred 2026-12-12."
          />
          {summaryFromVoice && (
            <p className="voice-hint">Drafted from your voice recording — edit it freely, or leave it as is.</p>
          )}
        </fieldset>

        <fieldset>
          <legend>Quick declarations</legend>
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
          <legend>Document checklist</legend>
          <p className="fieldset-hint">
            Just tick what you have on hand — this is a checklist, not an upload. You can send everything later.
          </p>
          {REQUIRED_DOCS[claimType].map((doc) => (
            <label className={`doc-check ${docs.has(doc) ? 'ticked' : ''}`} key={doc}>
              <input type="checkbox" checked={docs.has(doc)} onChange={() => toggleDoc(doc)} />
              <span className="doc-icon" aria-hidden="true">
                {DOC_ICONS[doc] ?? '📄'}
              </span>
              <span className="doc-name">{doc.replaceAll('_', ' ')}</span>
              <span className="doc-state">{docs.has(doc) ? 'have it' : 'missing'}</span>
            </label>
          ))}
        </fieldset>

        <fieldset>
          <legend>
            Car photos <span className="legend-optional">optional</span>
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
          <legend>Repair estimate</legend>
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
              <input type="number" min={0} value={line.amount_inr} onChange={(e) => setLine(i, { amount_inr: Number(e.target.value) })} />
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
              <h3>Smart check</h3>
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
          {submitting ? 'Sending…' : 'File my claim'}
        </button>
        <p className="reassure">Your details stay private · Every update lands in tracking · Small claims are auto-approved</p>
      </form>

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
              Filing assistant <em>grounded in this form</em>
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
            <input value={chatQ} onChange={(e) => setChatQ(e.target.value)} placeholder="Ask about documents, payout, garage…" />
            <button type="submit" disabled={chatBusy || !chatQ.trim()} aria-label="Send">
              ➤
            </button>
          </form>
        </section>
      )}
    </>
  )
}
