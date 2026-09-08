import { EventEmitter } from 'events'
import WebSocket from 'ws'
import type { ActivityEvent, Platform } from '@shared/types'
import { BROWSER_HEADERS, browserFetch, describeNetworkError } from './http'
import { BROKER_BASE } from './auth/kick'

/**
 * Kick follower alerts.
 *
 * Kick delivers events only by webhook to a public HTTPS URL, so unlike Twitch
 * - whose EventSub has a WebSocket transport a desktop app can use directly -
 * this cannot work without a server in the middle. The broker that already
 * holds the client secret receives the webhook, verifies Kick's signature, and
 * pushes it down a socket to whichever app is listening for that channel.
 *
 * Follows are also the one Kick audience event that never appears on the public
 * chat socket: `FollowersUpdated` was tried and never arrived once on a live
 * 277k-follower channel, so this path is the only one there is.
 */

const SUBSCRIPTIONS_URL = 'https://api.kick.com/public/v1/events/subscriptions'

/** Registering the subscription needs this; the app asks for it at login. */
export const KICK_EVENTS_SCOPE = 'events:subscribe'

export type KickTokenProvider = (
  platformId: string
) => Promise<{ token: string; scopes: string[] } | null>

/**
 * The webhooks Hydracast asks Kick to deliver.
 *
 * All four ride on the one `events:subscribe` scope already requested, so
 * unlike Twitch this needs no reconnect from anyone.
 */
const KICK_EVENTS = [
  'channel.followed',
  'channel.subscription.new',
  'channel.subscription.renewal',
  'channel.subscription.gifts'
]

const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** What the broker says happened. */
export type BrokerKind = 'followed' | 'sub' | 'resub' | 'gift'

const KINDS: BrokerKind[] = ['followed', 'sub', 'resub', 'gift']

/** One event as the broker relays it. */
export interface BrokerFollow {
  id: string
  at: number
  kind: BrokerKind
  /** Who caused it: the follower, subscriber, or gifter. */
  actor: string
  actorId: string
  /** Months for a subscription, subs given for a gift batch; 0 when moot. */
  amount: number
}

/**
 * Reads a frame from the broker.
 *
 * Two shapes: a backlog sent on connect, covering events that arrived while
 * the app was shut, and single events pushed live afterwards.
 *
 * Tolerant of a broker older than this app, because the two are deployed
 * separately and there is no moment when they are guaranteed to match.
 */
export function readBrokerFrame(raw: unknown): BrokerFollow[] {
  const msg = rec(raw)
  const one = (v: unknown): BrokerFollow | null => {
    const e = rec(v)
    // `actor` is the field a current broker sets; `followerName` is what one
    // built before other event kinds existed sent, and is still the only field
    // a follow relayed by an older deploy carries.
    const actor = str(e['actor']) || str(e['followerName'])
    if (!actor) return null
    const kind = str(e['kind'])
    return {
      id: str(e['id']),
      at: typeof e['at'] === 'number' ? (e['at'] as number) : Date.now(),
      kind: KINDS.includes(kind as BrokerKind) ? (kind as BrokerKind) : 'followed',
      actor,
      actorId: str(e['actorId']) || str(e['followerId']),
      amount: typeof e['amount'] === 'number' ? (e['amount'] as number) : 0
    }
  }
  if (msg['type'] === 'backlog') {
    const events = Array.isArray(msg['events']) ? msg['events'] : []
    return events.map(one).filter((e): e is BrokerFollow => !!e)
  }
  // 'follow' is the original frame name and still carries follows; 'event'
  // carries everything added since.
  if (msg['type'] === 'follow' || msg['type'] === 'event') {
    const single = one(msg['event'])
    return single ? [single] : []
  }
  return []
}

/** Plural without the "(s)" that makes an alert read like a form letter. */
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

/** How each relayed kind reads in the feed. */
function describe(event: BrokerFollow): { kind: ActivityEvent['kind']; detail: string } {
  switch (event.kind) {
    case 'sub':
      return {
        kind: 'subscription',
        detail: event.amount > 1 ? `subscribed for ${plural(event.amount, 'month')}` : 'subscribed'
      }
    case 'resub':
      return {
        kind: 'subscription',
        detail: event.amount > 0 ? `resubscribed, ${plural(event.amount, 'month')}` : 'resubscribed'
      }
    case 'gift':
      return {
        kind: 'gift',
        detail: `gifted ${plural(event.amount || 1, 'sub')}`
      }
    default:
      return { kind: 'follow', detail: 'followed' }
  }
}

/** Turns a relayed event into a feed entry. */
export function toActivity(follow: BrokerFollow, platformId: string): ActivityEvent {
  const { kind, detail } = describe(follow)
  return {
    // The id keeps its original prefix whatever the kind: it exists to survive
    // a redelivery, and changing it would double up events already on screen.
    id: `kick-follow-${follow.id || follow.actorId || follow.actor}`,
    platformId,
    platformKind: 'kick',
    timestamp: follow.at,
    kind,
    actor: follow.actor,
    detail,
    ...(follow.amount > 0 && follow.kind === 'gift'
      ? { amount: follow.amount, amountLabel: plural(follow.amount, 'sub') }
      : {}),
    ...(follow.amount > 0 && follow.kind !== 'gift' ? { amount: follow.amount } : {})
  }
}

/** What came of asking Kick to send this channel's follows. */
type SubscribeOutcome = 'ok' | 'needs-reconnect' | 'failed'

interface Connection {
  socket: WebSocket
  retryTimer: NodeJS.Timeout | null
  closedByUs: boolean
  attempts: number
  /** Newest event already delivered, so a reconnect does not replay it. */
  since: number
}

export class KickFollows extends EventEmitter {
  private tokens: KickTokenProvider
  private connections = new Map<string, Connection>()
  private wanted = new Map<string, Platform>()
  private subscribed = new Set<string>()
  /** Accounts already told to reconnect, so a retry loop says it once. */
  private warned = new Set<string>()
  /** Timers for attempts that never got as far as a socket. */
  private pending = new Map<string, NodeJS.Timeout>()
  /** How many such attempts in a row, so the backoff still grows. */
  private misses = new Map<string, number>()

  constructor(tokens: KickTokenProvider) {
    super()
    this.tokens = tokens
  }

  sync(platforms: Platform[]): void {
    const next = new Map<string, Platform>()
    for (const platform of platforms) {
      if (platform.kind === 'kick' && platform.enabled) next.set(platform.id, platform)
    }
    this.wanted = next

    // The union, not just the connections: a destination whose open never
    // produced a socket exists only as a pending timer, and iterating
    // connections alone left it retrying after it had been switched off.
    for (const id of new Set([...this.connections.keys(), ...this.pending.keys()])) {
      if (!next.has(id)) this.drop(id)
    }
    for (const id of next.keys()) {
      // A pending retry counts as being handled. Without this the entry-less
      // window left by a failed open would let sync start a second socket
      // alongside the one the timer is about to make, and every follow would
      // arrive twice.
      if (!this.connections.has(id) && !this.pending.has(id)) void this.open(id)
    }
  }

  private async open(platformId: string): Promise<void> {
    const platform = this.wanted.get(platformId)
    if (!platform || !BROKER_BASE) return

    const auth = await this.tokens(platformId)
    if (!auth) {
      this.retryLater(platformId)
      return
    }

    // The stored scope list is a hint, not the authority. It was a hard gate
    // once, and a token saved before `events:subscribe` joined the list made
    // this return before subscribing or connecting - so the feature was dead
    // and the only trace was one info line among the relay chatter. Kick gets
    // asked either way now, and Kick's answer decides.
    const outcome = await this.subscribe(platformId, auth.token)
    if (outcome === 'needs-reconnect') {
      // Said once per connection, and loudly: this is the one failure here
      // that the user alone can clear, and it is invisible until they do.
      if (!this.warned.has(platformId)) {
        this.warned.add(platformId)
        this.emit(
          'log',
          'warn',
          `${platform.name}: disconnect and reconnect this account to turn on follower alerts`
        )
      }
      return
    }

    const previous = this.connections.get(platformId)
    const url = `${BROKER_BASE.replace(/^http/, 'ws')}/kick/stream?since=${previous?.since ?? 0}`
    // Sent as a header rather than a query parameter: a token in a URL ends up
    // in request logs, and this one can post as the user.
    const socket = new WebSocket(url, { headers: { authorization: `Bearer ${auth.token}` } })

    const conn: Connection = {
      socket,
      retryTimer: null,
      closedByUs: false,
      attempts: (previous?.attempts ?? 0) + 1,
      since: previous?.since ?? 0
    }
    this.connections.set(platformId, conn)

    socket.on('open', () => {
      conn.attempts = 0
      this.misses.delete(platformId)
      this.emit('log', 'info', `${platform.name}: follower alerts active`)
    })

    socket.on('message', (data) => {
      let parsed: unknown
      try {
        parsed = JSON.parse(data.toString())
      } catch {
        return
      }
      for (const follow of readBrokerFrame(parsed)) {
        if (follow.at > conn.since) conn.since = follow.at
        this.emit('activity', toActivity(follow, platformId))
      }
    })

    socket.on('error', (err: Error) => {
      this.emit('log', 'warn', `${platform.name} follows: ${describeNetworkError(err)}`)
    })

    socket.on('close', () => {
      if (conn.closedByUs) return
      const delay = Math.min(60_000, 1000 * 2 ** Math.min(conn.attempts, 6))
      conn.retryTimer = setTimeout(() => {
        if (this.wanted.has(platformId)) void this.open(platformId)
      }, delay)
      if (typeof conn.retryTimer.unref === 'function') conn.retryTimer.unref()
    })
  }

  /**
   * Registers the webhook subscription with Kick.
   *
   * Idempotent in practice - Kick accepts a repeat without duplicating - but
   * tracked anyway so a flapping socket does not re-post it on every retry.
   * The callback URL is not sent here: it is configured on the app itself in
   * Kick's developer portal, which is why the broker URL has to be set there.
   *
   * Reports whether the account needs re-authorising, because that is the one
   * outcome the user has to act on and it cannot be recovered from by retrying.
   */
  private async subscribe(platformId: string, token: string): Promise<SubscribeOutcome> {
    if (this.subscribed.has(platformId)) return 'ok'
    const platform = this.wanted.get(platformId)
    if (!platform) return 'failed'
    try {
      const res = await browserFetch(SUBSCRIPTIONS_URL, {
        method: 'POST',
        headers: {
          ...BROWSER_HEADERS,
          authorization: `Bearer ${token}`,
          'content-type': 'application/json'
        },
        body: JSON.stringify({
          events: KICK_EVENTS.map((name) => ({ name, version: 1 })),
          method: 'webhook'
        })
      })
      if (res.ok) {
        this.subscribed.add(platformId)
        this.warned.delete(platformId)
        return 'ok'
      }
      // 401 is an expired token, which refreshes on its own; 403 is the token
      // being genuinely short this scope, which only a fresh consent fixes.
      if (res.status === 403) return 'needs-reconnect'

      let body: Record<string, unknown> = {}
      try {
        body = rec(JSON.parse((await res.text()) || '{}'))
      } catch {
        /* Kick sometimes answers with nothing at all; the status carries it */
      }
      this.emit(
        'log',
        'warn',
        `${platform.name}: could not subscribe to alerts - ${
          str(body['message']) || `HTTP ${res.status}`
        }`
      )
      return 'failed'
    } catch (err) {
      this.emit('log', 'warn', `${platform.name} follows: ${describeNetworkError(err)}`)
      return 'failed'
    }
  }

  /**
   * Arms another attempt after an open that never reached a socket.
   *
   * The reason this exists: `open` gives up early whenever it cannot get a
   * token, and a token needs the network, so an internet drop made it return
   * with no socket and no timer - permanently, because the stale connection
   * entry then made `sync` skip the destination too. A follow arriving just
   * after the connection came back was never seen. Not having a token *right
   * now* is not the same as not having an account.
   */
  private retryLater(platformId: string): void {
    if (this.pending.has(platformId)) return
    const missed = (this.misses.get(platformId) ?? 0) + 1
    this.misses.set(platformId, missed)
    const timer = setTimeout(
      () => {
        this.pending.delete(platformId)
        if (this.wanted.has(platformId)) void this.open(platformId)
      },
      Math.min(60_000, 1000 * 2 ** Math.min(missed, 6))
    )
    if (typeof timer.unref === 'function') timer.unref()
    this.pending.set(platformId, timer)
  }

  private drop(platformId: string): void {
    const timer = this.pending.get(platformId)
    if (timer) clearTimeout(timer)
    this.pending.delete(platformId)
    this.misses.delete(platformId)

    const conn = this.connections.get(platformId)
    if (!conn) return
    conn.closedByUs = true
    if (conn.retryTimer) clearTimeout(conn.retryTimer)
    conn.socket.close()
    this.connections.delete(platformId)
    this.subscribed.delete(platformId)
    this.warned.delete(platformId)
  }

  stop(): void {
    for (const id of new Set([...this.connections.keys(), ...this.pending.keys()])) this.drop(id)
    this.wanted.clear()
  }
}
