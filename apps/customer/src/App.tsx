import { useEffect, useState } from 'react'
import { api } from './api'
import './App.css'

type Health = { status: string }

function App() {
  const [health, setHealth] = useState<'checking' | 'ok' | 'down'>('checking')

  useEffect(() => {
    api<Health>('/health')
      .then((h) => setHealth(h.status === 'ok' ? 'ok' : 'down'))
      .catch(() => setHealth('down'))
  }, [])

  return (
    <main style={{ fontFamily: 'sans-serif', padding: '2rem' }}>
      <h1>ClaimDesk — Customer</h1>
      <p>File and track car insurance claims. (Task 1 scaffold — filing lands in Task 3.)</p>
      <p>
        Backend API (localhost:8000):{' '}
        {health === 'checking' && 'checking…'}
        {health === 'ok' && <strong style={{ color: 'green' }}>connected</strong>}
        {health === 'down' && <strong style={{ color: 'red' }}>offline</strong>}
      </p>
    </main>
  )
}

export default App
