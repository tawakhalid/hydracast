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
/** New subs, resubs and gift batches all sit behind this one. */
export const SUBS_SCOPE = 'channel:read:subscriptions'
/** Cheers. Raids need nothing. */
export const BITS_SCOPE = 'bits:read'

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
      /** Twitch's own id for this delivery - unique, and stable if it repeats. */
      messageId: string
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
      messageId: str(meta['message_id']),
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
  platform: Pick<Platform, 'id'>,
  messageId = ''
): ActivityEvent | null {
  const actor = str(event['user_name']) || str(event['user_login'])
  if (!actor) return null
  const at = Date.parse(str(event['followed_at']))
  const when = Number.isFinite(at) ? at : Date.now()
  return {
    id: messageId ? `twitch-${messageId}` : `follow-${str(event['user_id']) || actor}-${when}`,
    platformId: platform.id,
    platformKind: 'twitch',
    timestamp: when,
    kind: 'follow',
    actor,
    detail: 'followed'
  }
}

/**
 * Twitch's tier codes as a viewer would say them.
 *
 * Prime subscriptions arrive as tier 1000 with nothing to distinguish them, so
 * they read as Tier 1 here rather than being guessed at.
 */
function tierName(tier: unknown): string {
  const code = str(tier)
  if (code === '2000') return 'Tier 2'
  if (code === '3000') return 'Tier 3'
  return 'Tier 1'
}

const num = (v: unknown): number => {
  const n = typeof v === 'string' ? Number(v) : v
  return typeof n === 'number' && Number.isFinite(n) ? n : 0
}

/** Plural without the "(s)" that makes an alert read like a form letter. */
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

/**
 * The fields every reader below fills in the same way.
 *
 * The id prefers Twitch's message id: it is unique per delivery, and two gift
 * subs landing in the same millisecond would otherwise collide on a key built
 * from the actor and the clock.
 */
function base(
  kind: ActivityEvent['kind'],
  actor: string,
  platform: Pick<Platform, 'id'>,
  messageId: string
): ActivityEvent {
  return {
    id: messageId ? `twitch-${messageId}` : `${kind}-${actor}-${Date.now()}`,
    platformId: platform.id,
    platformKind: 'twitch',
    timestamp: Date.now(),
    kind,
    actor,
    detail: ''
  }
}

/** An anonymous gifter or cheerer has no name; Twitch says so with a flag. */
const actorOf = (event: Record<string, unknown>, fallback: string): string =>
  event['is_anonymous'] === true ? fallback : str(event['user_name']) || str(event['user_login'])

/**
 * A new subscription.
 *
 * Gifted subs also arrive here, once per recipient, alongside the single
 * `channel.subscription.gift` announcing the batch. Reporting both would show
 * a twenty-sub gift bomb as twenty-one entries, so the per-recipient copies are
 * dropped and the batch is what the feed shows.
 */
export function readSubscribe(
  event: Record<string, unknown>,
  platform: Pick<Platform, 'id'>,
  messageId = ''
): ActivityEvent | null {
  if (event['is_gift'] === true) return null
  const actor = str(event['user_name']) || str(event['user_login'])
  if (!actor) return null
  return {
    ...base('subscription', actor, platform, messageId),
    detail: `subscribed at ${tierName(event['tier'])}`
  }
}

/** A resubscription, which is the only one carrying a message and a streak. */
export function readResub(
  event: Record<string, unknown>,
  platform: Pick<Platform, 'id'>,
  messageId = ''
): ActivityEvent | null {
  const actor = str(event['user_name']) || str(event['user_login'])
  if (!actor) return null
  const months = num(event['cumulative_months'])
  const streak = num(event['streak_months'])
  const parts = [`resubscribed at ${tierName(event['tier'])}`]
  if (months > 0) parts.push(`${plural(months, 'month')} total`)
  if (streak > 1) parts.push(`${plural(streak, 'month')} in a row`)
  const text = str(rec(event['message'])['text'])
  return {
    ...base('subscription', actor, platform, messageId),
    detail: parts.join(', '),
    amount: months || undefined,
    ...(text ? { message: text } : {})
  }
}

/** A gift batch: one event however many subs were given. */
export function readGift(
  event: Record<string, unknown>,
  platform: Pick<Platform, 'id'>,
  messageId = ''
): ActivityEvent | null {
  const actor = actorOf(event, 'Anonymous')
  if (!actor) return null
  const total = num(event['total']) || 1
  const lifetime = num(event['cumulative_total'])
  const detail = `gifted ${plural(total, `${tierName(event['tier'])} sub`)}`
  return {
    ...base('gift', actor, platform, messageId),
    detail: lifetime > total ? `${detail}, ${lifetime} in total` : detail,
    amount: total,
    amountLabel: plural(total, 'sub')
  }
}

/** Bits. The message is the cheer text with the cheermotes still in it. */
export function readCheer(
  event: Record<string, unknown>,
  platform: Pick<Platform, 'id'>,
  messageId = ''
): ActivityEvent | null {
  const actor = actorOf(event, 'Anonymous')
  if (!actor) return null
  const bits = num(event['bits'])
  const text = str(event['message'])
  return {
    ...base('cheer', actor, platform, messageId),
    detail: `cheered ${plural(bits, 'bit')}`,
    amount: bits,
    amountLabel: plural(bits, 'bit'),
    ...(text ? { message: text } : {})
  }
}

/**
 * An incoming raid.
 *
 * Only ever inbound: the condition below is keyed on `to_broadcaster_user_id`,
 * so a raid this channel sends elsewhere never reaches the feed.
 */
export function readRaid(
  event: Record<string, unknown>,
  platform: Pick<Platform, 'id'>,
  messageId = ''
): ActivityEvent | null {
  const actor =
    str(event['from_broadcaster_user_name']) || str(event['from_broadcaster_user_login'])
  if (!actor) return null
  const viewers = num(event['viewers'])
  return {
    ...base('raid', actor, platform, messageId),
    detail: `raided with ${plural(viewers, 'viewer')}`,
    amount: viewers,
    amountLabel: plural(viewers, 'viewer')
  }
}

/**
 * One EventSub subscription Hydracast opens, and everything that differs
 * between them.
 *
 * A table rather than a switch because four separate things have to agree per
 * event type - the scope, the condition shape, the payload reader and the
 * quota bookkeeping - and keeping them on one line each is what stops a new
 * event type being added in three places and forgotten in the fourth.
 */
export interface EventSpec {
  type: string
  version: string
  /** What the feed gains, for a message a user can act on. */
  label: string
  /** Scope Twitch demands, or '' when the broadcaster's own token suffices. */
  scope: string
  condition: (userId: string) => Record<string, string>
  read: (
    event: Record<string, unknown>,
    platform: Pick<Platform, 'id'>,
    messageId: string
  ) => ActivityEvent | null
}

const own = (userId: string): Record<string, string> => ({ broadcaster_user_id: userId })

export const EVENT_SPECS: EventSpec[] = [
  {
    type: 'channel.follow',
    version: '2',
    label: 'follows',
    scope: FOLLOWS_SCOPE,
    // The only condition needing a second field: Twitch treats reading
    // followers as a moderator action, performed here on one's own channel.
    condition: (id) => ({ broadcaster_user_id: id, moderator_user_id: id }),
    read: readFollow
  },
  {
    type: 'channel.subscribe',
    version: '1',
    label: 'subs',
    scope: SUBS_SCOPE,
    condition: own,
    read: readSubscribe
  },
  {
    type: 'channel.subscription.message',
    version: '1',
    label: 'resubs',
    scope: SUBS_SCOPE,
    condition: own,
    read: readResub
  },
  {
    type: 'channel.subscription.gift',
    version: '1',
    label: 'gifts',
    scope: SUBS_SCOPE,
    condition: own,
    read: readGift
  },
  {
    type: 'channel.cheer',
    version: '1',
    label: 'cheers',
    scope: BITS_SCOPE,
    condition: own,
    read: readCheer
  },
  {
    type: 'channel.raid',
    version: '1',
    label: 'raids',
    // Inbound raids need no scope; the condition alone establishes the right
    // to read them, because it names the channel receiving the raid.
    scope: '',
    condition: (id) => ({ to_broadcaster_user_id: id }),
    read: readRaid
  }
]

/** Every subscription type Hydracast owns, for quota bookkeeping. */
const OWNED_TYPES = new Set(EVENT_SPECS.map((s) => s.type))

/**
 * Turns any notification Hydracast subscribed to into a feed entry.
 *
 * Returns null for a type with no reader, which is how an event that arrives
 * after being unsubscribed - or one Twitch adds to an existing type - stays
 * out of the feed instead of appearing blank.
 */
export function readActivity(
  subscriptionType: string,
  event: Record<string, unknown>,
  platform: Pick<Platform, 'id'>,
  messageId = ''
): ActivityEvent | null {
  const spec = EVENT_SPECS.find((s) => s.type === subscriptionType)
  return spec ? spec.read(event, platform, messageId) : null
}

/**
 * Picks out subscriptions left behind by sockets that are already gone.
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
    if (!OWNED_TYPES.has(str(sub['type']))) continue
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
  /** Accounts already told which alerts a reconnect would add. */
  private hinted = new Set<string>()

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

      case 'notification': {
        this.armKeepalive(platformId, conn)
        const activity = readActivity(
          frame.subscriptionType,
          frame.event,
          platform,
          frame.messageId
        )
        if (activity) this.emit('activity', activity)
        break
      }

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
          `${platform.name}: Twitch revoked alerts (${frame.reason || 'unknown'}) - reconnect it`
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

    // A token issued before an event type existed simply lacks its scope, and
    // no amount of retrying adds one. Those are skipped and named once; the
    // rest still subscribe, so an old login keeps the alerts it always had.
    const held = (spec: EventSpec): boolean => !spec.scope || auth.scopes.includes(spec.scope)
    const missing = EVENT_SPECS.filter((spec) => !held(spec))

    try {
      const live: string[] = []
      let failed: { spec: EventSpec; why: string }[] = []
      let quota = false

      for (const spec of EVENT_SPECS.filter(held)) {
        const result = await this.createSubscription(auth, sessionId, spec)
        if (result.ok) live.push(spec.label)
        else {
          failed.push({ spec, why: result.why })
          quota = quota || result.quota
        }
      }

      // Clearing the subscriptions of dead sockets is the only way out of a
      // full quota, and doing it here beats telling the user to restart.
      if (quota) {
        const cleared = await this.purgeStale(auth, sessionId)
        if (cleared > 0) {
          const many = cleared === 1 ? '' : 's'
          this.emit(
            'log',
            'info',
            `${platform.name}: cleared ${cleared} stale subscription${many}`
          )
          const retry = failed
          failed = []
          for (const { spec } of retry) {
            const result = await this.createSubscription(auth, sessionId, spec)
            if (result.ok) live.push(spec.label)
            else failed.push({ spec, why: result.why })
          }
        }
      }

      if (live.length > 0) {
        this.warned.delete(platformId)
        this.emit('log', 'info', `${platform.name}: alerts active - ${live.join(', ')}`)
      }
      if (missing.length > 0 && !this.hinted.has(platformId)) {
        this.hinted.add(platformId)
        const adds = missing.map((spec) => spec.label).join(', ')
        this.emit('log', 'info', `${platform.name}: reconnect the account to add ${adds} alerts`)
      }
      if (failed.length > 0) {
        const which = failed.map((f) => f.spec.label).join(', ')
        this.warnOnce(platformId, `${platform.name}: ${which} unavailable - ${failed[0].why}`)
      }

      // One live subscription is enough to keep the socket: Twitch only culls
      // a session holding none, which is the loop this return value guards.
      return live.length > 0
    } catch (err) {
      this.warnOnce(platformId, `${platform.name} alerts: ${describeNetworkError(err)}`)
      return false
    }
  }

  /** One attempt at creating one subscription, with any refusal classified. */
  private async createSubscription(
    auth: { token: string; userId: string },
    sessionId: string,
    spec: EventSpec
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
        type: spec.type,
        version: spec.version,
        condition: spec.condition(auth.userId),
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
   * Deletes the subscriptions of sockets that are already gone.
   *
   * Lists every type rather than the one that hit the quota: the dead session
   * that filled it held all of them, and clearing one type at a time would
   * take a reconnect per event type to fully recover.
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
    const res = await browserFetch(SUBSCRIPTIONS_URL, { headers })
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
    this.hinted.delete(platformId)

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
