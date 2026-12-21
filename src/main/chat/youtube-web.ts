import { EventEmitter } from 'events'
import type { ActivityEvent, ActivityKind, ChatMessage, Platform } from '@shared/types'
import { describeNetworkError } from '../http'

/**
 * YouTube live chat read the way youtube.com's own chat window reads it, so no
 * API key, Google project or quota is involved.
 *
 * Three steps, all against public pages:
 *  1. The channel's `/live` page names the video that is live right now.
 *  2. The `live_chat` popout for that video carries the client version and the
 *     continuation token for the "Live chat" view (not "Top chat", which hides
 *     messages YouTube rates as low quality).
 *  3. `youtubei/v1/live_chat/get_live_chat` is polled with that token; every
 *     answer brings new actions and the token and wait for the next call.
 *
 * None of this is documented. The shapes parsed here were captured from live
 * public streams on 2026-12-22; when YouTube changes them the status line says
 * which step broke rather than leaving the feed silently empty.
 *
 * Node's fetch is used, not Chromium's: these requests need a browser
 * User-Agent and a consent cookie, both of which Chromium forbids a page-style
 * fetch from setting, and YouTube serves Node without complaint.
 */

const ORIGIN = 'https://www.youtube.com'
const HEADERS: Record<string, string> = {
  'user-agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  'accept-language': 'en-US,en;q=0.9',
  // Answers the EU cookie-consent interstitial, which otherwise replaces every
  // page with a consent form that has no video or chat in it.
  cookie: 'SOCS=CAI; CONSENT=YES+'
}

/** How often to look again while the channel is not live. */
const OFFLINE_RETRY_MS = 30_000
/** Wait after a failed poll, doubled each time up to the cap. */
const ERROR_RETRY_MS = 5_000
const ERROR_RETRY_MAX_MS = 60_000
/** Bounds on the wait YouTube asks for between polls. */
const MIN_POLL_MS = 1_000
const MAX_POLL_MS = 10_000

type Json = any // eslint-disable-line @typescript-eslint/no-explicit-any

/** Accepts a bare id, a watch, live or youtu.be URL. */
export function extractVideoId(input: string): string | null {
  const s = input.trim()
  if (/^[\w-]{11}$/.test(s)) return s
  const m = s.match(/(?:[?&]v=|youtu\.be\/|\/live\/|\/shorts\/)([\w-]{11})/)
  return m ? m[1] : null
}

/**
 * The `/live` page for whatever the user typed as the channel: a `UC...` id, an
 * `@handle`, or a channel URL in any of the forms YouTube shows.
 */
export function channelLiveUrl(input: string): string | null {
  const s = input.trim().replace(/\/+$/, '')
  if (!s) return null
  if (/^UC[\w-]{22}$/.test(s)) return `${ORIGIN}/channel/${s}/live`
  if (/^@[\w.-]+$/.test(s)) return `${ORIGIN}/${s}/live`
  const m = s.match(/youtube\.com\/(channel\/UC[\w-]{22}|@[\w.-]+|c\/[\w.-]+|user\/[\w.-]+)/i)
  if (m) return `${ORIGIN}/${m[1]}/live`
  // A bare handle typed without its @.
  if (/^[\w.-]{3,30}$/.test(s)) return `${ORIGIN}/@${s}/live`
  return null
}

/**
 * The video a channel's `/live` page is showing, or null when it is not live.
 * The page names the video in `currentVideoEndpoint`; an offline channel's
 * `/live` falls back to its home page, which has no such endpoint, and a
 * scheduled stream has one but is not yet `isLive`.
 */
export function findLiveVideoId(html: string): string | null {
  const m = html.match(/"currentVideoEndpoint":\{[^]*?"url":"\/watch\?v=([\w-]{11})/)
  if (!m) return null
  return /"isLive":true/.test(html) ? m[1] : null
}

/** True for a `UC...` channel id, the only form the Data API accepts. */
export function isChannelId(input: string): boolean {
  return /^UC[\w-]{22}$/.test(input.trim())
}

/**
 * The video live on a channel right now, read from its public `/live` page, or
 * null when it is not live. Works for every form the channel field accepts, so
 * the API path can use it too when it was given a handle or a URL.
 */
export async function liveVideoOnChannel(input: string): Promise<string | null> {
  const url = channelLiveUrl(input)
  if (!url) throw new Error(`"${input.trim()}" is not a YouTube channel, @handle or channel URL`)
  const res = await fetch(url, { headers: HEADERS })
  if (res.status === 404) throw new Error('YouTube has no such channel')
  if (!res.ok) throw new Error(`YouTube answered HTTP ${res.status}`)
  if (/consent\.(youtube|google)\.com/.test(res.url)) {
    throw new Error('YouTube asked for cookie consent instead of serving the page')
  }
  return findLiveVideoId(await res.text())
}

export interface ChatPage {
  clientVersion: string
  /** Token for the unfiltered "Live chat" view. */
  continuation: string
}

/** Pulls the client version and the "Live chat" continuation from the popout. */
export function readChatPage(html: string): ChatPage | string {
  const clientVersion = html.match(/"INNERTUBE_CONTEXT_CLIENT_VERSION":"([^"]+)"/)?.[1]
  if (!clientVersion) return 'the chat page carries no client version'
  const raw = html.match(/(?:window\["ytInitialData"\]|var ytInitialData)\s*=\s*(\{.+?\});\s*<\/script>/s)?.[1]
  if (!raw) return 'the chat page carries no chat data - the broadcast may have chat turned off'
  let data: Json
  try {
    data = JSON.parse(raw)
  } catch {
    return 'the chat data on the page could not be read'
  }
  const renderer = data?.contents?.liveChatRenderer
  if (!renderer) return 'this broadcast has no live chat'
  const items: Json[] =
    renderer.header?.liveChatHeaderRenderer?.viewSelector?.sortFilterSubMenuRenderer?.subMenuItems ?? []
  // "Live chat" is the second entry; fall back to whatever the page opened on.
  const live = items[1]?.continuation?.reloadContinuationData?.continuation
  const opened = renderer.continuations?.[0] && nextContinuation(renderer.continuations)?.continuation
  const continuation = live || opened
  if (!continuation) return 'the chat page carries no continuation token'
  return { clientVersion, continuation }
}

/** The token and wait in a `continuations` array, whichever variant it is. */
export function nextContinuation(list: Json): { continuation: string; timeoutMs: number } | null {
  const first = Array.isArray(list) ? list[0] : null
  if (!first) return null
  const inner: Json =
    first.invalidationContinuationData ??
    first.timedContinuationData ??
    first.reloadContinuationData ??
    first.liveChatReplayContinuationData ??
    Object.values(first)[0]
  if (!inner?.continuation) return null
  return { continuation: String(inner.continuation), timeoutMs: Number(inner.timeoutMs) || 5000 }
}

/** Joins a `runs` array into text; emoji become the character or :shortcut:. */
export function runsText(field: Json): string {
  if (!field) return ''
  if (typeof field.simpleText === 'string') return field.simpleText
  return ((field.runs ?? []) as Json[])
    .map((r) => {
      if (typeof r.text === 'string') return r.text
      const e = r.emoji
      if (!e) return ''
      if (!e.isCustomEmoji && typeof e.emojiId === 'string') return e.emojiId
      return e.shortcuts?.[0] ?? e.searchTerms?.[0] ?? ''
    })
    .join('')
}

/** YouTube shows handles as `@name`; the feed shows names without the sigil. */
function authorOf(r: Json): string {
  return runsText(r.authorName).replace(/^@/, '') || 'Viewer'
}

function timeOf(r: Json): number {
  const us = Number(r.timestampUsec)
  return Number.isFinite(us) && us > 0 ? Math.round(us / 1000) : Date.now()
}

/**
 * Owner and moderator badges carry an icon type; a membership badge carries a
 * custom picture and a tooltip such as "Member (6 months)" instead.
 */
function badgesOf(r: Json): { badges: string[]; owner: boolean; moderator: boolean; member: boolean } {
  let owner = false
  let moderator = false
  let member = false
  let verified = false
  for (const b of (r.authorBadges ?? []) as Json[]) {
    const badge = b.liveChatAuthorBadgeRenderer ?? {}
    const icon = badge.icon?.iconType
    if (icon === 'OWNER') owner = true
    else if (icon === 'MODERATOR') moderator = true
    else if (icon === 'VERIFIED') verified = true
    else if (badge.customThumbnail || /^member/i.test(badge.tooltip ?? '')) member = true
  }
  const badges = [
    owner ? 'owner' : '',
    moderator ? 'moderator' : '',
    member ? 'member' : '',
    verified ? 'verified' : ''
  ].filter(Boolean)
  return { badges, owner, moderator, member }
}

export interface ParsedActions {
  messages: ChatMessage[]
  activity: ActivityEvent[]
}

/**
 * Turns a batch of chat actions into feed messages and activity events.
 * Anything that is not chat or a paid or membership event - mode changes,
 * placeholders, the welcome notice, deletions, tickers - is skipped.
 */
export function parseActions(actions: Json[], platformId: string): ParsedActions {
  const messages: ChatMessage[] = []
  const activity: ActivityEvent[] = []

  const message = (r: Json, text: string): void => {
    const b = badgesOf(r)
    messages.push({
      id: String(r.id),
      platformId,
      platformKind: 'youtube',
      timestamp: timeOf(r),
      author: authorOf(r),
      message: text,
      badges: b.badges,
      isModerator: b.moderator,
      isSubscriber: b.member,
      isOwner: b.owner
    })
  }

  const event = (
    r: Json,
    kind: ActivityKind,
    detail: string,
    extra: { amountLabel?: string; message?: string; actor?: string } = {}
  ): void => {
    activity.push({
      id: String(r.id),
      platformId,
      platformKind: 'youtube',
      timestamp: timeOf(r),
      kind,
      actor: extra.actor ?? authorOf(r),
      detail,
      amountLabel: extra.amountLabel || undefined,
      message: extra.message || undefined
    })
  }

  for (const action of actions ?? []) {
    const item = action?.addChatItemAction?.item
    if (!item) continue

    if (item.liveChatTextMessageRenderer) {
      const r = item.liveChatTextMessageRenderer
      const text = runsText(r.message)
      if (text) message(r, text)
    } else if (item.liveChatPaidMessageRenderer) {
      const r = item.liveChatPaidMessageRenderer
      const amount = runsText(r.purchaseAmountText)
      const text = runsText(r.message)
      event(r, 'donation', `sent a Super Chat${amount ? ` of ${amount}` : ''}`, { amountLabel: amount, message: text })
    } else if (item.liveChatPaidStickerRenderer) {
      const r = item.liveChatPaidStickerRenderer
      const amount = runsText(r.purchaseAmountText)
      event(r, 'donation', `sent a Super Sticker${amount ? ` of ${amount}` : ''}`, { amountLabel: amount })
    } else if (item.liveChatMembershipItemRenderer) {
      const r = item.liveChatMembershipItemRenderer
      // A milestone puts "Member for 6 months" in the primary text and the
      // viewer's own words in `message`; a new member has only a welcome line
      // in the subtext, which reads wrongly after a name, so it is not used.
      const primary = runsText(r.headerPrimaryText)
      const months = primary.match(/(\d+)\s*month/i)?.[1]
      if (primary) {
        event(r, 'subscription', `has been a member for ${months ?? '?'} month${months === '1' ? '' : 's'}`, {
          amountLabel: months ? `${months} month${months === '1' ? '' : 's'}` : undefined,
          message: runsText(r.message)
        })
      } else {
        event(r, 'subscription', 'became a member')
      }
    } else if (item.liveChatSponsorshipsGiftPurchaseAnnouncementRenderer) {
      const r = item.liveChatSponsorshipsGiftPurchaseAnnouncementRenderer
      const header = r.header?.liveChatSponsorshipsHeaderRenderer ?? {}
      const text = runsText(header.primaryText)
      const count = text.match(/(\d+)/)?.[1]
      event(r, 'gift', `gifted ${count ?? ''} membership${count === '1' ? '' : 's'}`.replace('  ', ' '), {
        actor: runsText(header.authorName).replace(/^@/, '') || 'Viewer',
        amountLabel: count ? `${count} gift${count === '1' ? '' : 's'}` : undefined
      })
    }
  }
  return { messages, activity }
}

/** Live chat for one YouTube destination, with no API key. */
export class YouTubeWebChat extends EventEmitter {
  private platform: Platform
  private timer: NodeJS.Timeout | null = null
  private stopped = false
  private seen = new Set<string>()
  private clientVersion = ''
  private continuation = ''
  private errorWait = ERROR_RETRY_MS
  /** The first poll returns recent history; it is marked seen, not shown. */
  private primed = false

  constructor(platform: Platform) {
    super()
    this.platform = platform
  }

  async connect(): Promise<void> {
    this.stopped = false
    const chat = this.platform.chat
    if (!(chat.youtubeVideoId || '').trim() && !(chat.youtubeChannelId || '').trim()) {
      this.emit('status', 'error', 'Enter your channel (@handle or UC... id) to read YouTube chat')
      return
    }
    this.emit('status', 'connecting')
    await this.join()
  }

  /** Finds the live video and its chat, then starts polling. */
  private async join(): Promise<void> {
    if (this.stopped) return
    try {
      const videoId = await this.resolveVideoId()
      if (this.stopped) return
      if (!videoId) {
        this.emit('status', 'connecting', 'Waiting for the channel to go live')
        this.schedule(() => this.join(), OFFLINE_RETRY_MS)
        return
      }

      const html = await this.page(`${ORIGIN}/live_chat?is_popout=1&v=${videoId}`)
      if (this.stopped) return
      const page = readChatPage(html)
      if (typeof page === 'string') throw new Error(`YouTube chat: ${page}`)

      this.clientVersion = page.clientVersion
      this.continuation = page.continuation
      this.primed = false
      this.errorWait = ERROR_RETRY_MS
      this.emit('status', 'connected', videoId)
      await this.poll()
    } catch (err) {
      this.fail(err, () => this.join())
    }
  }

  private async resolveVideoId(): Promise<string | null> {
    const direct = (this.platform.chat.youtubeVideoId || '').trim()
    if (direct) {
      const id = extractVideoId(direct)
      if (!id) throw new Error(`"${direct}" is not a YouTube video id or URL`)
      return id
    }
    return liveVideoOnChannel(this.platform.chat.youtubeChannelId || '')
  }

  private async page(url: string): Promise<string> {
    const res = await fetch(url, { headers: HEADERS })
    if (res.status === 404) throw new Error('YouTube has no such channel or video')
    if (!res.ok) throw new Error(`YouTube answered HTTP ${res.status}`)
    if (/consent\.(youtube|google)\.com/.test(res.url)) {
      throw new Error('YouTube asked for cookie consent instead of serving the page')
    }
    return res.text()
  }

  private async poll(): Promise<void> {
    if (this.stopped || !this.continuation) return
    try {
      const res = await fetch(`${ORIGIN}/youtubei/v1/live_chat/get_live_chat?prettyPrint=false`, {
        method: 'POST',
        headers: { ...HEADERS, 'content-type': 'application/json' },
        body: JSON.stringify({
          context: { client: { clientName: 'WEB', clientVersion: this.clientVersion, hl: 'en' } },
          continuation: this.continuation
        })
      })
      if (this.stopped) return
      if (!res.ok) throw new Error(`YouTube chat answered HTTP ${res.status}`)
      const body: Json = await res.json()
      const live = body?.continuationContents?.liveChatContinuation
      const next = live && nextContinuation(live.continuations)
      if (!next) {
        // No token back means the chat closed: the stream ended, or chat was
        // turned off. Go back to watching for the next broadcast.
        this.continuation = ''
        this.emit('status', 'connecting', 'The broadcast ended - waiting for the channel to go live')
        this.schedule(() => this.join(), OFFLINE_RETRY_MS)
        return
      }

      this.deliver(live.actions ?? [])
      this.continuation = next.continuation
      this.errorWait = ERROR_RETRY_MS
      this.schedule(() => this.poll(), Math.min(MAX_POLL_MS, Math.max(MIN_POLL_MS, next.timeoutMs)))
    } catch (err) {
      // The token is still good after a network blip; poll it again.
      this.fail(err, () => this.poll())
    }
  }

  private deliver(actions: Json[]): void {
    const { messages, activity } = parseActions(actions, this.platform.id)
    const showing = this.primed
    this.primed = true
    for (const m of messages) {
      if (this.seen.has(m.id)) continue
      this.seen.add(m.id)
      if (showing) this.emit('message', m)
    }
    for (const a of activity) {
      if (this.seen.has(a.id)) continue
      this.seen.add(a.id)
      if (showing) this.emit('activity', a)
    }
    // Ids only matter for overlap between neighbouring polls; keep the set small.
    if (this.seen.size > 5000) this.seen = new Set([...this.seen].slice(-1000))
  }

  private fail(err: unknown, retry: () => Promise<void>): void {
    if (this.stopped) return
    const wait = this.errorWait
    this.errorWait = Math.min(ERROR_RETRY_MAX_MS, this.errorWait * 2)
    this.emit('status', 'error', `${describeNetworkError(err)} - retrying in ${Math.round(wait / 1000)}s`)
    this.schedule(retry, wait)
  }

  private schedule(fn: () => Promise<void>, ms: number): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => void fn(), ms)
  }

  disconnect(): void {
    this.stopped = true
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.continuation = ''
    this.seen.clear()
    this.emit('status', 'disconnected')
  }
}
