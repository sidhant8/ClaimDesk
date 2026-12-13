import { useEffect, useState } from 'react'
import { api } from './api'
import Dashboard from './Dashboard'
import FileClaim from './FileClaim'
import Garages from './Garages'
import Policies from './Policies'
import Track from './Track'
import './App.css'

// Hash routes: shareable and testable, no router dependency.
type Route =
  | { view: 'dashboard' }
  | { view: 'file' }
  | { view: 'track'; id: string }
  | { view: 'policies' }
  | { view: 'garages' }

function parseHash(): Route {
  const h = window.location.hash.replace(/^#\/?/, '')
  const [head, rest] = h.split('/')
  if (head === 'track') return { view: 'track', id: rest ? decodeURIComponent(rest) : '' }
  if (head === 'file') return { view: 'file' }
  if (head === 'policies') return { view: 'policies' }
  if (head === 'garages') return { view: 'garages' }
  return { view: 'dashboard' }
}

const NAV: { href: string; label: string; view: Route['view'] }[] = [
  { href: '#/', label: 'Dashboard', view: 'dashboard' },
  { href: '#/file', label: 'File a claim', view: 'file' },
  { href: '#/track', label: 'Track', view: 'track' },
  { href: '#/policies', label: 'My policies', view: 'policies' },
  { href: '#/garages', label: 'Garages', view: 'garages' },
]

export default function App() {
  const [health, setHealth] = useState<'checking' | 'ok' | 'down'>('checking')
  const [route, setRoute] = useState<Route>(parseHash)

  useEffect(() => {
    api<{ status: string }>('/health')
      .then((h) => setHealth(h.status === 'ok' ? 'ok' : 'down'))
      .catch(() => setHealth('down'))
  }, [])

  useEffect(() => {
    const onHash = () => setRoute(parseHash())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  return (
    <div className="shell">
      <header className="topbar">
        <span className="logo">
          Claim<strong>Desk</strong>
        </span>
        <nav className="topnav" aria-label="Main">
          {NAV.map((n) => (
            <a key={n.href} href={n.href} className={route.view === n.view ? 'active' : ''}>
              {n.label}
            </a>
          ))}
        </nav>
        <span className={`api-dot ${health}`}>
          {health === 'ok' ? 'connected' : health === 'checking' ? 'checking…' : 'offline'}
        </span>
      </header>

      <main className={`page ${route.view === 'dashboard' || route.view === 'policies' || route.view === 'garages' ? 'page-wide' : ''} ${route.view === 'track' ? 'page-narrow' : ''}`}>
        {route.view === 'dashboard' && <Dashboard />}
        {route.view === 'file' && <FileClaim />}
        {route.view === 'track' && <Track key={route.id} initialId={route.id} />}
        {route.view === 'policies' && <Policies />}
        {route.view === 'garages' && <Garages />}
      </main>

      <footer className="footer">ClaimDesk · ACKO Buildathon demo · synthetic data, not a real insurer</footer>
    </div>
  )
}
