import { useEffect, useState } from 'react'
import type { IngestServerInfo, PlatformKind } from '@shared/types'

interface Props {
  kind: PlatformKind
  /** The destination's current ingest URL. */
  url: string
  onPick: (url: string) => void
}

const same = (a: string, b: string): boolean =>
  a.trim().replace(/\/+$/, '').toLowerCase() === b.trim().replace(/\/+$/, '').toLowerCase()

/**
 * The servers a platform can be sent to, each with how long it takes to reach
 * from this PC, nearest first. Choosing one fills in the ingest URL.
 *
 * The distance matters more than it looks: one connection can only carry so
 * much over a long path, so a far server can hold a stream below the bitrate
 * that was asked for even on a fast line.
 */
export default function ServerPicker({ kind, url, onPick }: Props) {
  const [servers, setServers] = useState<IngestServerInfo[] | null>(null)
  const [round, setRound] = useState(0)

  useEffect(() => {
    let current = true
    setServers(null)
    void window.hydracast.ingestServers(kind).then((list) => {
      if (current) setServers(list)
    })
    return () => {
      current = false
    }
  }, [kind, round])

  const chosen = servers?.find((s) => same(s.url, url))
  const nearest = servers?.find((s) => s.latencyMs >= 0)

  return (
    <div className="field">
      <label>Server</label>
      <div style={{ display: 'flex', gap: 8 }}>
        <select
          className="input"
          style={{ flex: 1, minWidth: 0 }}
          disabled={!servers}
          value={chosen?.url ?? ''}
          onChange={(e) => e.target.value && onPick(e.target.value)}
        >
          {!servers && <option value="">Measuring the servers...</option>}
          {servers && !chosen && <option value="">Another address - typed in below</option>}
          {servers?.map((s) => (
            <option key={s.url} value={s.url}>
              {s.latencyMs >= 0 ? `${s.latencyMs} ms` : 'no answer'} - {s.name}
            </option>
          ))}
        </select>
        <button className="btn" disabled={!servers} onClick={() => setRound((n) => n + 1)}>
          Measure again
        </button>
      </div>
      {servers && nearest && (
        <div className="hint" style={{ marginTop: 6 }}>
          {chosen && chosen.latencyMs >= 0 && chosen.latencyMs > nearest.latencyMs * 1.25 + 10
            ? `${nearest.name} answers in ${nearest.latencyMs} ms, against ${chosen.latencyMs} ms for the one chosen. A nearer server can carry a higher bitrate.`
            : 'The time each server takes to answer from this PC, nearest first. A nearer server can carry a higher bitrate.'}
        </div>
      )}
    </div>
  )
}
