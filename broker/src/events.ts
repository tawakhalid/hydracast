/**
 * Kick audience events, and the one piece of state this broker holds.
 *
 * Kick only delivers events by webhook to a public HTTPS URL, so a desktop app
 * cannot receive them directly - which is why these were the audience events
 * Hydracast could not show for Kick. The broker already exists to hold the
 * client secret, so it is also the only public address Hydracast has.
 *
 * This is a relay with a short memory, not a store: each channel keeps at most
 * the last few dozen events for a few hours so an app that was closed when
 * someone followed still sees it, and nothing else is retained. Viewer names
 * are the only personal data here and they expire on their own.
 */

/** How many recent events a channel keeps. */
const MAX_EVENTS = 50

/** How long an unread event is worth keeping. */
const TTL_MS = 6 * 60 * 60 * 1000

/** What happened. Follows came first, which is why they are the default. */
export type RelayKind = 'followed' | 'sub' | 'resub' | 'gift'

/**
 * One relayed event.
 *
 * The shape is additive on purpose. Hydracast is published free and installs
 * update on their own schedule, so this broker always has older apps talking
 * to it - apps that know only `followerName` and only the `follow` frame. Two
 * rules keep them working:
 *
 *  - `followerName` is filled in for follows and left empty for everything
 *    else, so an older app drops what it cannot describe rather than
 *    announcing a subscription as a follow;
 *  - non-follow events go out under a frame type older apps ignore.
 *
 * Neither costs anything here, and breaking either one silently corrupts the
 * activity feed of every install that has not updated.
 */
export interface RelayEvent {
  /** Kick's own message id, so a redelivery is recognisable. */
  id: string
  at: number
  /** Set for follows only - see above. */
  followerName: string
  followerId: string
  kind: RelayKind
  /** Who caused it: the follower, subscriber, or gifter. */
  actor: string
  actorId: string
  /** Months for a subscription, subs given for a gift batch; 0 when moot. */
  amount: number
}

/** Kept as the old name so existing imports keep reading. */
export type FollowEvent = RelayEvent

/**
 * Fills in what an event stored by an earlier broker had no field for.
 *
 * Events outlive a deploy by up to the TTL above, so the first few hours after
 * a release are served partly from records written by the previous version.
 */
function normalise(e: RelayEvent): RelayEvent {
  return {
    ...e,
    kind: e.kind ?? 'followed',
    actor: e.actor || e.followerName || '',
    actorId: e.actorId || e.followerId || '',
    amount: typeof e.amount === 'number' ? e.amount : 0
  }
}

/**
 * One channel's events, plus the sockets currently listening to it.
 *
 * A Durable Object rather than KV because an alert that arrives a minute late
 * is not an alert, and KV is eventually consistent. This is also what lets a
 * connected app be pushed to instead of polling, which keeps the token
 * verification to once per connection rather than once per poll.
 */
export class KickChannel {
  private state: DurableObjectState
  private sockets = new Set<WebSocket>()

  constructor(state: DurableObjectState) {
    this.state = state
  }

  private async recent(): Promise<RelayEvent[]> {
    const stored = (await this.state.storage.get<RelayEvent[]>('events')) ?? []
    const cutoff = Date.now() - TTL_MS
    return stored.filter((e) => e.at >= cutoff).map(normalise)
  }

  async fetch(req: Request): Promise<Response> {
    const url = new URL(req.url)

    if (url.pathname === '/ingest') {
      const event = normalise((await req.json()) as RelayEvent)
      const events = await this.recent()
      // Kick retries deliveries, so the same event can arrive twice.
      if (!events.some((e) => e.id === event.id)) {
        events.push(event)
        await this.state.storage.put('events', events.slice(-MAX_EVENTS))
        // Follows keep the frame name they have always had; anything else goes
        // out under one an older app ignores rather than misreads.
        const frame = event.kind === 'followed' ? 'follow' : 'event'
        const payload = JSON.stringify({ type: frame, event })
        for (const socket of this.sockets) {
          try {
            socket.send(payload)
          } catch {
            this.sockets.delete(socket)
          }
        }
      }
      return new Response(null, { status: 204 })
    }

    if (url.pathname === '/socket') {
      if (req.headers.get('upgrade') !== 'websocket') {
        return new Response('expected websocket', { status: 426 })
      }
      const pair = new WebSocketPair()
      const [client, server] = Object.values(pair)
      server.accept()
      this.sockets.add(server)
      server.addEventListener('close', () => this.sockets.delete(server))
      server.addEventListener('error', () => this.sockets.delete(server))

      // Anything missed while the app was shut, oldest first. The app dedupes
      // on id, so replaying a little is safer than dropping a follow.
      const since = Number(url.searchParams.get('since')) || 0
      const backlog = (await this.recent()).filter((e) => e.at > since)
      server.send(JSON.stringify({ type: 'backlog', events: backlog }))

      return new Response(null, { status: 101, webSocket: client })
    }

    return new Response('not found', { status: 404 })
  }
}

/* ------------------------------------------------------------ signature ---*/

const PUBLIC_KEY_URL = 'https://api.kick.com/public/v1/public-key'

let cachedKey: CryptoKey | null = null

function pemToDer(pem: string): Uint8Array {
  const body = pem
    .replace(/-----BEGIN PUBLIC KEY-----/, '')
    .replace(/-----END PUBLIC KEY-----/, '')
    .replace(/\s+/g, '')
  const raw = atob(body)
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  return bytes
}

/** Kick's signing key, fetched once per isolate. */
async function publicKey(): Promise<CryptoKey | null> {
  if (cachedKey) return cachedKey
  try {
    const res = await fetch(PUBLIC_KEY_URL, { headers: { accept: 'application/json' } })
    if (!res.ok) return null
    const body = (await res.json()) as { data?: { public_key?: string } }
    const pem = body.data?.public_key
    if (!pem) return null
    cachedKey = await crypto.subtle.importKey(
      'spki',
      pemToDer(pem),
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify']
    )
    return cachedKey
  } catch {
    return null
  }
}

/**
 * Checks that a webhook really came from Kick.
 *
 * Not optional. This endpoint is public by necessity, so without verification
 * anyone who learned the URL could post invented follower alerts straight into
 * a user's activity feed. Kick signs `id.timestamp.body` with RSA-SHA256 and
 * publishes the key.
 */
export async function verifySignature(
  messageId: string,
  timestamp: string,
  rawBody: string,
  signature: string
): Promise<boolean> {
  const key = await publicKey()
  if (!key || !messageId || !timestamp || !signature) return false
  try {
    const sig = pemToDer(signature)
    return await crypto.subtle.verify(
      'RSASSA-PKCS1-v1_5',
      key,
      sig,
      new TextEncoder().encode(`${messageId}.${timestamp}.${rawBody}`)
    )
  } catch {
    return false
  }
}

/* --------------------------------------------------------------- parsing --*/

const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' ? (v as Record<string, unknown>) : {}

/**
 * Reads a `channel.followed` body.
 *
 * Kick sends no timestamp on this event, so arrival time is the best available
 * and is recorded here rather than left for the app to invent - the broker is
 * the first thing to see it.
 */
export function readFollowed(
  body: unknown,
  messageId: string,
  now = Date.now()
): { broadcasterId: string; event: RelayEvent } | null {
  return readEvent('channel.followed', body, messageId, now)
}

/** Kick's webhook types, mapped to what the feed calls them. */
const KICK_EVENT_KINDS: Record<string, RelayKind> = {
  'channel.followed': 'followed',
  'channel.subscription.new': 'sub',
  'channel.subscription.renewal': 'resub',
  'channel.subscription.gifts': 'gift'
}

/** The types this broker asks Kick for, and therefore accepts. */
export const KICK_EVENT_TYPES = Object.keys(KICK_EVENT_KINDS)

const nameOf = (v: unknown): string => String(rec(v)['username'] ?? '')
const idOf = (v: unknown): string => String(rec(v)['user_id'] ?? '')

/**
 * Turns one Kick webhook into a relayable event.
 *
 * Each type names its actor in a different field - `follower`, `subscriber`,
 * `gifter` - and a gift batch names its size only by how many giftees it
 * lists, so there is no shared shape to lean on.
 */
export function readEvent(
  type: string,
  body: unknown,
  messageId: string,
  now = Date.now()
): { broadcasterId: string; event: RelayEvent } | null {
  const kind = KICK_EVENT_KINDS[type]
  if (!kind) return null

  const b = rec(body)
  const broadcasterId = idOf(b['broadcaster'])
  if (!broadcasterId) return null

  let actor = ''
  let actorId = ''
  let amount = 0

  if (kind === 'followed') {
    actor = nameOf(b['follower'])
    actorId = idOf(b['follower'])
  } else if (kind === 'gift') {
    // A gifter who chose to stay anonymous still deserves an entry; only the
    // name is missing, and the batch is the thing worth showing.
    actor = nameOf(b['gifter']) || 'Anonymous'
    actorId = idOf(b['gifter'])
    amount = Array.isArray(b['giftees']) ? (b['giftees'] as unknown[]).length : 0
  } else {
    actor = nameOf(b['subscriber'])
    actorId = idOf(b['subscriber'])
    const months = Number(b['duration'])
    amount = Number.isFinite(months) && months > 0 ? months : 0
  }

  if (!actor) return null
  return {
    broadcasterId,
    event: {
      id: messageId,
      at: now,
      // Filled in for follows alone, so an app that predates the other kinds
      // discards them instead of calling a subscription a follow.
      followerName: kind === 'followed' ? actor : '',
      followerId: kind === 'followed' ? actorId : '',
      kind,
      actor,
      actorId,
      amount
    }
  }
}
