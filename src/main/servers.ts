import { lookup } from 'dns/promises'
import type { IngestServerInfo, PlatformKind } from '@shared/types'
import { PLATFORM_PRESETS, SERVER_CHOICE_KINDS } from '@shared/types'
import { measureLatency, parseEndpoint } from './latency'

interface NamedServer {
  name: string
  url: string
}

/** How long a fetched list is trusted. The servers a platform runs change rarely. */
const LIST_TTL_MS = 10 * 60 * 1000
const TWITCH_LIST = 'https://ingest.twitch.tv/ingests'

/**
 * YouTube publishes no list, but its servers are fixed: a main one and a
 * backup, each reachable with or without encryption.
 */
const YOUTUBE: NamedServer[] = [
  { name: 'Primary', url: 'rtmp://a.rtmp.youtube.com/live2' },
  { name: 'Primary, encrypted (RTMPS)', url: 'rtmps://a.rtmps.youtube.com:443/live2' },
  { name: 'Backup', url: 'rtmp://b.rtmp.youtube.com/live2?backup=1' },
  { name: 'Backup, encrypted (RTMPS)', url: 'rtmps://b.rtmps.youtube.com:443/live2?backup=1' }
]

let twitch: { at: number; servers: NamedServer[] } | null = null

/**
 * Twitch's own list of the servers it suggests for wherever the request comes
 * from. The address every guide gives, live.twitch.tv, is kept at the top: it
 * lets Twitch choose, which is not always the nearest.
 */
async function twitchServers(): Promise<NamedServer[]> {
  const automatic: NamedServer = {
    name: 'Automatic - Twitch chooses',
    url: PLATFORM_PRESETS.find((p) => p.kind === 'twitch')!.url
  }
  if (twitch && Date.now() - twitch.at < LIST_TTL_MS) return twitch.servers
  try {
    const res = await fetch(TWITCH_LIST, { signal: AbortSignal.timeout(6000) })
    const body = (await res.json()) as { ingests?: { name?: string; url_template?: string }[] }
    const listed: NamedServer[] = []
    for (const ingest of body.ingests ?? []) {
      const url = (ingest.url_template ?? '').replace(/\/\{stream_key\}$/, '')
      if (!ingest.name || !parseEndpoint(url)) continue
      if (!listed.some((s) => s.url === url)) listed.push({ name: ingest.name, url })
    }
    if (!listed.length) return [automatic]
    twitch = { at: Date.now(), servers: [automatic, ...listed] }
    return twitch.servers
  } catch {
    // Offline, or Twitch is not answering: the one address that always exists.
    return [automatic]
  }
}

/**
 * Every server a platform can be sent to, each with the time it takes to reach
 * from here, nearest first. A server that did not answer comes last, at -1.
 */
export async function ingestServers(kind: PlatformKind): Promise<IngestServerInfo[]> {
  if (!SERVER_CHOICE_KINDS.includes(kind)) return []
  const servers = kind === 'twitch' ? await twitchServers() : YOUTUBE
  const timed = await Promise.all(
    servers.map(async (server): Promise<IngestServerInfo> => {
      const endpoint = parseEndpoint(server.url)
      if (!endpoint) return { ...server, latencyMs: -1 }
      // The name is looked up first and the address timed by itself. Left to
      // the connection, the lookup is counted too, and a dozen of them queued
      // behind one another made near servers read as hundreds of ms away.
      let host: string
      try {
        host = (await lookup(endpoint.host)).address
      } catch {
        return { ...server, latencyMs: -1 }
      }
      const first = await measureLatency({ ...endpoint, host }, 3000)
      const second = first >= 0 ? await measureLatency({ ...endpoint, host }, 3000) : -1
      const answers = [first, second].filter((ms) => ms >= 0)
      return { ...server, latencyMs: answers.length ? Math.min(...answers) : -1 }
    })
  )
  return timed.sort((a, b) => {
    if (a.latencyMs < 0 || b.latencyMs < 0) return (a.latencyMs < 0 ? 1 : 0) - (b.latencyMs < 0 ? 1 : 0)
    return a.latencyMs - b.latencyMs
  })
}
