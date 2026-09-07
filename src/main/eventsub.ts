import { EventEmitter } from 'events'
import WebSocket from 'ws'
import type { ActivityEvent, Platform } from '@shared/types'
import { BROWSER_HEADERS, browserFetch, describeNetworkError } from './http'
import { TWITCH_CLIENT_ID } from './auth/device'

/**
 * Twitch follower alerts, over EventSub's WebSocket transport.
 *
 * Follows are the one audience event that never reaches the anonymous IRC
 * connection the chat reader uses, which is why `follow` has existed as an
 * ActivityKind with nothing emitting it. EventSub carries them, and its
 * WebSocket transport takes a *user* access token - so unlike Kick, whose
 * follows only arrive by webhook to a public URL, this needs no server at all.
 * The account is already connected; this just listens.
 *
 * Twitch drops the socket if it hears nothing for longer than the keepalive it
 * advertises, and hands out a replacement socket rather than expecting a
 * reconnect, so both are handled explicitly below.
 */

const EVENTSUB_WS = 'wss://eventsub.wss.twitch.tv/ws'
const SUBSCRIPTIONS_URL = 'https://api.twitch.tv/helix/eventsub/subscriptions'

/** Reading a channel's followers is gated behind a moderator scope. */
export const FOLLOWS_SCOPE = 'moderator:read:followers'

const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
const str = (v: unknown): string => (typeof v === 'string' ? v : '')

/** What a frame off the socket turned out to be. */
export type Frame =
  | { type: 'welcome'; sessionId: string; keepaliveSec: number }
  | { type: 'keepalive' }
  | {
      type: 'notification'
      subscriptionType: string
      event: Record<string, unknown>
    }
  | { type: 'reconnect'; url: string }
  | { type: 'revocation'; reason: string }
  | { type: 'other' }

/**
 * Classifies one EventSub frame.
 *
 * Pure so the whole protocol can be exercised without a socket: welcome,
 * keepalive, reconnect and revocation are all failure-adjacent paths that are
 * painful to provoke against the live service.
 */
export function readFrame(raw: unknown): Frame {
  const msg = rec(raw)
  const meta = rec(msg['metadata'])
  const payload = rec(msg['payload'])
  const type = str(meta['message_type'])

  if (type === 'session_welcome') {
    const session = rec(payload['session'])
    const secs = Number(session['keepalive_timeout_seconds'])
    return {
      type: 'welcome',
      sessionId: str(session['id']),
      keepaliveSec: Number.isFinite(secs) && secs > 0 ? secs : 10
    }
  }
  if (type === 'session_keepalive') return { type: 'keepalive' }
  if (type === 'session_reconnect') {
    return {
      type: 'reconnect',
      url: str(rec(payload['session'])['reconnect_url'])
    }
  }
  if (type === 'revocation') {
    return {
      type: 'revocation',
      reason: str(rec(payload['subscription'])['status'])
    }
  }
  if (type === 'notification') {
    return {
      type: 'notification',
      subscriptionType: str(meta['subscription_type']),
      event: rec(payload['event'])
    }
  }
  return { type: 'other' }
}

/**
 * Turns a `channel.follow` notification into a feed entry.
 *
 * Twitch supplies its own timestamp; using it rather than arrival time keeps
 * the feed honest when a reconnect delivers a short backlog.
 */
export function readFollow(
  event: Record<string, unknown>,
  platform: Pick<Platform, 'id'>
): ActivityEvent | null {
  const actor = str(event['user_name']) || str(event['user_login'])
  if (!actor) return null
  const at = Date.parse(str(event['followed_at']))
  return {
    id: `follow-${str(event['user_id']) || actor}-${Number.isFinite(at) ? at : Date.now()}`,
    platformId: platform.id,
    platformKind: 'twitch',
    timestamp: Number.isFinite(at) ? at : Date.now(),
    kind: 'follow',
    actor,
    detail: 'followed'
  }
}

/**
 * Picks out follow subscriptions left behind by sockets that are already gone.
 *
 * Twitch allows three subscriptions with one type and condition, counts a
 * subscription against that quota until it clears it, and clears it lazily -
 * so a socket that dies leaves its own sitting in the way. A handful of
 * reconnects in quick succession is enough to fill the quota with
 * subscriptions belonging to sockets that no longer exist, and every new one
 * is refused from then on.
 *
 * Deliberately conservative: an `enabled` subscription belongs to a session
 * that is still connected, which may well be this app running somewhere else,
 * and taking its alerts away to make room would trade one silent client for
 * another. Only the ones Twitch has already given up on are cleared, and the
 * caller's own session is never touched.
 */
export function staleSubscriptions(body: unknown, keepSessionId: string): string[] {
  const data = rec(body)['data']
  if (!Array.isArray(data)) return []

  const ids: string[] = []
  for (const entry of data) {
    const sub = rec(entry)
    if (str(sub['type']) !== 'channel.follow') continue
    if (str(sub['status']) === 'enabled') continue
    const id = str(sub['id'])
    if (!id || str(rec(sub['transport'])['session_id']) === keepSessionId) continue
    ids.push(id)
  }
  return ids
}

/** Where the token for a platform comes from; supplied by the auth session. */
export type FollowTokenProvider = (
  platformId: string
) => Promise<{ token: string; userId: string; scopes: string[] } | null>

/** Whether a subscription attempt landed, and if not, whether the quota is why. */
type CreateResult = { ok: true } | { ok: false; quota: boolean; why: string }

interface Connection {
  socket: WebSocket
  keepaliveTimer: NodeJS.Timeout | null
  retryTimer: NodeJS.Timeout | null
  closedByUs: boolean
  attempts: number
}

export class TwitchEventSub extends EventEmitter {
  private tokens: FollowTokenProvider
  private connections = new Map<string, Connection>()
  private wanted = new Map<string, Platform>()
  /** Timers for attempts that never got as far as a socket. */
  private pending = new Map<string, NodeJS.Timeout>()
  /** How many such attempts in a row, so the backoff still grows. */
  private misses = new Map<string, number>()
  /** The warning currently showing per platform, so it is not repeated. */
  private warned = new Map<string, string>()

  constructor(tokens: FollowTokenProvider) {
    super()
    this.tokens = tokens
  }

  /**
   * Brings connections in line with the platforms that should have one.
   *
   * Called whenever configuration or auth changes; connecting is driven by the
   * account being connected rather than by the stream being live, because a
   * follow can arrive at any time.
   */
  sync(platforms: Platform[]): void {
    const next = new Map<string, Platform>()
    for (const platform of platforms) {
      if (platform.kind === 'twitch' && platform.enabled) next.set(platform.id, platform)
    }
    this.wanted = next

    // The union, not just the connections: a destination whose open never
    // produced a socket exists only as a pending timer, and iterating
    // connections alone left it retrying after it had been switched off.
    for (const id of new Set([...this.connections.keys(), ...this.pending.keys()])) {
      if (!next.has(id)) this.dropConnection(id)
    }
    for (const id of next.keys()) {
      // A pending retry counts as being handled. Without this the entry-less
      // window left by a failed open would let sync start a second socket
      // alongside the one the timer is about to make, and every follow would
      // arrive twice.
      if (!this.connections.has(id) && !this.pending.has(id)) void this.open(id, EVENTSUB_WS)
    }
  }

  private async open(platformId: string, url: string): Promise<void> {
    const platform = this.wanted.get(platformId)
    if (!platform) return

    const auth = await this.tokens(platformId)
    if (!auth) {
      this.retryLater(platformId)
      return
    }
    if (!auth.scopes.includes(FOLLOWS_SCOPE)) {
      // Accounts connected before follows existed have no such scope. Say so
      // once, rather than reconnecting forever against a subscription that
      // Twitch will refuse every time.
      this.emit('log', 'info', `${platform.name}: reconnect the account to enable follower alerts`)
      return
    }

    const socket = new WebSocket(url)
    const conn: Connection = {
      socket,
      keepaliveTimer: null,
      retryTimer: null,
      closedByUs: false,
      attempts: (this.connections.get(platformId)?.attempts ?? 0) + 1
    }
    this.connections.set(platformId, conn)

    socket.on('message', (data) => {
      let parsed: unknown
      try {
        parsed = JSON.parse(data.toString())
      } catch {
        return
      }
      void this.handle(platformId, conn, readFrame(parsed))
    })

    socket.on('error', (err: Error) => {
      this.emit('log', 'warn', `${platform.name} follows: ${describeNetworkError(err)}`)
    })

    socket.on('close', () => {
      if (conn.keepaliveTimer) clearTimeout(conn.keepaliveTimer)
      if (conn.closedByUs) return
      this.scheduleRetry(platformId, conn)
    })
  }

  private async handle(platformId: string, conn: Connection, frame: Frame): Promise<void> {
    const platform = this.wanted.get(platformId)
    if (!platform) return

    switch (frame.type) {
      case 'welcome': {
        this.armKeepalive(platformId, conn, frame.keepaliveSec)
        // The backoff resets when the subscription is live, not when the socket
        // opens. Resetting on the socket alone turned a refused subscription
        // into a hot loop that never widened: Twitch closes a session holding
        // no subscriptions after ten seconds, and the reconnect that followed
        // counted as a first attempt every time, so this retried roughly every
        // twelve seconds for as long as the app was left running.
        if (await this.subscribe(platformId, frame.sessionId)) {
          conn.attempts = 0
          this.misses.delete(platformId)
        }
        break
      }

      case 'keepalive':
        this.armKeepalive(platformId, conn)
        break

      case 'notification':
        this.armKeepalive(platformId, conn)
        if (frame.subscriptionType === 'channel.follow') {
          const activity = readFollow(frame.event, platform)
          if (activity) this.emit('activity', activity)
        }
        break

      case 'reconnect':
        // Twitch hands over a replacement socket and keeps the old one alive
        // until it is connected, so this is a handover, not an outage.
        conn.closedByUs = true
        conn.socket.close()
        if (frame.url) void this.open(platformId, frame.url)
        break

      case 'revocation':
        this.emit(
          'log',
          'warn',
          `${platform.name}: Twitch revoked follower alerts (${frame.reason || 'unknown'}) - reconnect the account`
        )
        this.dropConnection(platformId)
        break
    }
  }

  /**
   * Twitch closes a silent socket, so a missed keepalive means the connection
   * is already gone even though the OS has not noticed yet.
   */
  private armKeepalive(platformId: string, conn: Connection, seconds?: number): void {
    if (conn.keepaliveTimer) clearTimeout(conn.keepaliveTimer)
    const window = (seconds ?? 10) * 1000 + 5000
    conn.keepaliveTimer = setTimeout(() => {
      conn.socket.terminate()
    }, window)
    if (typeof conn.keepaliveTimer.unref === 'function') conn.keepaliveTimer.unref()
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
        if (this.wanted.has(platformId)) void this.open(platformId, EVENTSUB_WS)
      },
      Math.min(30_000, 1000 * 2 ** Math.min(missed, 5))
    )
    if (typeof timer.unref === 'function') timer.unref()
    this.pending.set(platformId, timer)
  }

  private scheduleRetry(platformId: string, conn: Connection): void {
    const delay = Math.min(30_000, 1000 * 2 ** Math.min(conn.attempts, 5))
    conn.retryTimer = setTimeout(() => {
      if (this.wanted.has(platformId)) void this.open(platformId, EVENTSUB_WS)
    }, delay)
    if (typeof conn.retryTimer.unref === 'function') conn.retryTimer.unref()
  }

  /**
   * Registers the follow subscription against this socket's session.
   *
   * `moderator_user_id` is the broadcaster themselves: Hydracast reads follows
   * for the account that logged in, never for anyone else's channel.
   *
   * Reports whether the subscription is live, because the reconnect backoff
   * keys off that rather than off the socket having opened.
   */
  private async subscribe(platformId: string, sessionId: string): Promise<boolean> {
    const platform = this.wanted.get(platformId)
    const auth = await this.tokens(platformId)
    if (!platform || !auth) return false

    try {
      let result = await this.createSubscription(auth, sessionId)

      // Clearing the subscriptions of dead sockets is the only way out of a
      // full quota, and doing it here beats telling the user to restart.
      if (!result.ok && result.quota) {
        const cleared = await this.purgeStale(auth, sessionId)
        if (cleared > 0) {
          const many = cleared === 1 ? '' : 's'
          const note = `${platform.name}: cleared ${cleared} stale follow subscription${many}`
          this.emit('log', 'info', note)
          result = await this.createSubscription(auth, sessionId)
        }
      }

      if (result.ok) {
        this.warned.delete(platformId)
        this.emit('log', 'info', `${platform.name}: follower alerts active`)
        return true
      }
      const why = result.why
      this.warnOnce(platformId, `${platform.name}: follower alerts unavailable - ${why}`)
      return false
    } catch (err) {
      this.warnOnce(platformId, `${platform.name} follows: ${describeNetworkError(err)}`)
      return false
    }
  }

  /** One attempt at creating the subscription, with any refusal classified. */
  private async createSubscription(
    auth: { token: string; userId: string },
    sessionId: string
  ): Promise<CreateResult> {
    const res = await browserFetch(SUBSCRIPTIONS_URL, {
      method: 'POST',
      headers: {
        ...BROWSER_HEADERS,
        'client-id': TWITCH_CLIENT_ID,
        authorization: `Bearer ${auth.token}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        type: 'channel.follow',
        version: '2',
        condition: { broadcaster_user_id: auth.userId, moderator_user_id: auth.userId },
        transport: { method: 'websocket', session_id: sessionId }
      })
    })
    if (res.ok) return { ok: true }

    let body: Record<string, unknown> = {}
    try {
      body = rec(JSON.parse((await res.text()) || '{}'))
    } catch {
      /* An error page rather than JSON; the status still carries the meaning */
    }
    const why = str(body['message']) || `HTTP ${res.status}`
    // 409 is Twitch's own code for a full quota, but the wording is what was
    // actually seen in the wild, so either one counts.
    return { ok: false, quota: res.status === 409 || /maximum/i.test(why), why }
  }

  /**
   * Deletes the follow subscriptions of sockets that are already gone.
   *
   * Reports how many went, so the caller only bothers retrying when the
   * attempt actually freed something up.
   */
  private async purgeStale(auth: { token: string }, sessionId: string): Promise<number> {
    const headers = {
      ...BROWSER_HEADERS,
      'client-id': TWITCH_CLIENT_ID,
      authorization: `Bearer ${auth.token}`
    }
    const res = await browserFetch(`${SUBSCRIPTIONS_URL}?type=channel.follow`, { headers })
    if (!res.ok) return 0

    let listed: unknown
    try {
      listed = JSON.parse((await res.text()) || '{}')
    } catch {
      return 0
    }

    let cleared = 0
    for (const id of staleSubscriptions(listed, sessionId)) {
      const url = `${SUBSCRIPTIONS_URL}?id=${encodeURIComponent(id)}`
      const gone = await browserFetch(url, { method: 'DELETE', headers })
      if (gone.ok) cleared++
    }
    return cleared
  }

  /**
   * Logs a warning unless it is the one already showing.
   *
   * The refused subscription this was written for repeated an identical line
   * every twelve seconds for hours, burying everything else in the log -
   * including whatever would have explained it. A different reason still gets
   * through, and a success clears the slate.
   */
  private warnOnce(platformId: string, message: string): void {
    if (this.warned.get(platformId) === message) return
    this.warned.set(platformId, message)
    this.emit('log', 'warn', message)
  }

  private dropConnection(platformId: string): void {
    const timer = this.pending.get(platformId)
    if (timer) clearTimeout(timer)
    this.pending.delete(platformId)
    this.misses.delete(platformId)
    this.warned.delete(platformId)

    const conn = this.connections.get(platformId)
    if (!conn) return
    conn.closedByUs = true
    if (conn.keepaliveTimer) clearTimeout(conn.keepaliveTimer)
    if (conn.retryTimer) clearTimeout(conn.retryTimer)
    conn.socket.close()
    this.connections.delete(platformId)
  }

  stop(): void {
    // Includes destinations that only ever had a retry timer, which
    // dropConnection alone would skip on its early return.
    for (const id of new Set([...this.connections.keys(), ...this.pending.keys()])) {
      this.dropConnection(id)
    }
    this.wanted.clear()
  }
}
