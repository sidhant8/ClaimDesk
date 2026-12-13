// Dashboard — the customer's simple starting point.
// Every feature lives on its own page; this just points the way.

const TILES = [
  {
    href: '#/file',
    icon: '📝',
    tone: 'mint',
    title: 'File a claim',
    desc: 'Tell us what happened in about two minutes — no paperwork maze.',
  },
  {
    href: '#/track',
    icon: '🔍',
    tone: 'sky',
    title: 'Track a claim',
    desc: 'Live status, payout estimate and every update, by claim ID.',
  },
  {
    href: '#/policies',
    icon: '🚗',
    tone: 'sand',
    title: 'My policies',
    desc: 'Coverage, IDV and no-claim bonus for each insured car.',
  },
  {
    href: '#/garages',
    icon: '📍',
    tone: 'lilac',
    title: 'Find a garage',
    desc: 'Network garages with cashless repairs, or get reimbursed.',
  },
]

const STEPS = [
  { title: 'Tell us what happened', detail: 'A short form — rough details are fine.' },
  { title: 'Tick the document checklist', detail: 'No uploads needed to get started.' },
  { title: 'Follow it to your account', detail: 'Status and payout update in real time.' },
]

export default function Dashboard() {
  return (
    <>
      <header className="page-head">
        <h1 className="page-title">What would you like to do today?</h1>
        <p className="page-sub">
          Your car insurance claims, in one loud, proud place. Pick a task below — everything takes care of itself
          from there.
        </p>
        <span className="burst" aria-hidden="true">
          ★ 2-minute claims ★
        </span>
        <div className="sticker-row" aria-hidden="true">
          <span className="sticker s1">★ No paperwork</span>
          <span className="sticker s2">★ Zero hold music</span>
          <span className="sticker s3">★ 100% drama-free</span>
        </div>
      </header>

      <nav className="tiles" aria-label="Features">
        {TILES.map((t) => (
          <a className="tile" key={t.href} href={t.href}>
            <span className={`tile-icon ${t.tone}`} aria-hidden="true">
              {t.icon}
            </span>
            <span className="tile-body">
              <span className="tile-title">{t.title}</span>
              <span className="tile-desc">{t.desc}</span>
            </span>
            <span className="tile-arrow" aria-hidden="true">
              →
            </span>
          </a>
        ))}
      </nav>

      <section className="how" aria-label="How it works">
        <h2>How it works</h2>
        <ol className="how-steps">
          {STEPS.map((s, i) => (
            <li key={s.title}>
              <span className="how-num">{i + 1}</span>
              <span>
                <strong>{s.title}</strong>
                <small>{s.detail}</small>
              </span>
            </li>
          ))}
        </ol>
      </section>
    </>
  )
}
