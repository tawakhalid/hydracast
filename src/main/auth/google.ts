import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { RefreshError } from './broker'
import type { TokenSet } from './device'
import type { PkcePair } from './kick'

/**
 * YouTube login: Google's "installed app" flow - authorization code + PKCE,
 * with the browser sent back to a loopback listener on this machine.
 *
 * The OAuth client is the user's own, created in their own Google Cloud project
 * and pasted into Settings. Hydracast ships no Google client of its own: the
 * one scope that can send chat is "sensitive", which caps an unverified project
 * at 100 users for its whole life, and a client shared by every download would
 * reach that and lock everyone out. A personal project never comes close.
 *
 * Google issues a client secret even to desktop clients and wants it on the
 * token calls, but says outright that an installed app's secret cannot be kept
 * secret and is not treated as one - PKCE is what protects the exchange. It is
 * still sealed at rest like every other credential in the config.
 */

const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke'
const API = 'https://www.googleapis.com/youtube/v3'

/**
 * One scope covers everything a connected YouTube account is used for. Reading
 * the stream key and the viewer count would need only `youtube.readonly`, but
 * sending chat needs this one, and asking twice would mean two consent screens.
 */
export const YOUTUBE_SCOPE = 'https://www.googleapis.com/auth/youtube.force-ssl'
export const YOUTUBE_SCOPES = [YOUTUBE_SCOPE]

/** The user's own OAuth client, from Settings. */
export interface GoogleClient {
  clientId: string
  clientSecret: string
}

const rec = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])

/** What a pasted client looks like; checked before the browser is opened. */
export function checkClient(client: Partial<GoogleClient> | undefined): string {
  const id = (client?.clientId ?? '').trim()
  const secret = (client?.clientSecret ?? '').trim()
  if (!id || !secret) return 'Enter your Google OAuth client ID and secret first'
  if (!/\.apps\.googleusercontent\.com$/.test(id)) {
    return 'The client ID should end in .apps.googleusercontent.com'
  }
  return ''
}

export function buildAuthUrl(client: GoogleClient, redirectUri: string, pkce: PkcePair): string {
  return `${AUTHORIZE_URL}?${new URLSearchParams({
    client_id: client.clientId.trim(),
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: YOUTUBE_SCOPES.join(' '),
    code_challenge: pkce.challenge,
    code_challenge_method: 'S256',
    state: pkce.state,
    // A refresh token is issued only with offline access, and only on a
    // consent screen - without `prompt=consent` a second login returns none.
    access_type: 'offline',
    prompt: 'consent'
  })}`
}

/** How the browser half of the flow ended. */
export type CallbackOutcome =
  | { status: 'code'; code: string }
  | { status: 'denied'; detail: string }
  | { status: 'error'; detail: string }

/** Classifies the query string Google redirects back with. */
export function readCallback(params: URLSearchParams, expectedState: string): CallbackOutcome {
  const error = str(params.get('error'))
  if (error) {
    return error === 'access_denied'
      ? { status: 'denied', detail: 'You declined the request on Google' }
      : { status: 'error', detail: str(params.get('error_description')) || error }
  }
  // A state mismatch is the one case that must never be treated as a login.
  if (params.get('state') !== expectedState) {
    return { status: 'error', detail: 'Login response did not match this request' }
  }
  const code = str(params.get('code'))
  if (!code) return { status: 'error', detail: 'Google returned no authorization code' }
  return { status: 'code', code }
}

const PAGE = (title: string, body: string): string =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title>` +
  `<body style="font:15px system-ui;padding:48px;background:#0f1014;color:#e8e8ea">` +
  `<h2 style="margin:0 0 8px">${title}</h2><p style="color:#9a9aa2">${body}</p>`

/**
 * Opens a listener on a free loopback port and serves the one redirect.
 *
 * Google accepts any port on 127.0.0.1 for a desktop client, so unlike Kick
 * nothing has to be registered ahead of time and nothing can be "in use". The
 * redirect URI is known only once the port is, so it is part of the result.
 */
export async function openCallback(
  expectedState: string,
  timeoutMs = 5 * 60_000
): Promise<{ redirectUri: string; result: Promise<CallbackOutcome>; cancel: () => void }> {
  let settle: (o: CallbackOutcome) => void = () => {}
  const result = new Promise<CallbackOutcome>((resolve) => {
    settle = resolve
  })

  let finished = false
  let timer: NodeJS.Timeout | null = null
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    if (url.pathname !== '/youtube/callback') {
      res.writeHead(404).end()
      return
    }
    const outcome = readCallback(url.searchParams, expectedState)
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(
      outcome.status === 'code'
        ? PAGE('YouTube connected', 'You can close this tab and return to Hydracast.')
        : PAGE('YouTube login failed', outcome.detail)
    )
    done(outcome)
  })
  const done = (outcome: CallbackOutcome): void => {
    if (finished) return
    finished = true
    if (timer) clearTimeout(timer)
    server.close()
    settle(outcome)
  }

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  server.on('error', (err) => done({ status: 'error', detail: err.message }))
  const port = (server.address() as AddressInfo).port

  timer = setTimeout(() => done({ status: 'error', detail: 'Timed out waiting for Google' }), timeoutMs)
  if (typeof timer.unref === 'function') timer.unref()

  return {
    redirectUri: `http://127.0.0.1:${port}/youtube/callback`,
    result,
    cancel: () => done({ status: 'error', detail: 'Cancelled' })
  }
}

/**
 * Reads a token reply. Google access tokens last an hour; the refresh token
 * comes only on the first exchange and is not replaced by a refresh, so the
 * caller keeps the old one when none comes back.
 */
export function readTokenSet(body: unknown, now = Date.now()): TokenSet {
  const b = rec(body)
  const token = str(b['access_token'])
  if (!token) {
    const error = str(b['error'])
    // invalid_grant: the refresh token was revoked, or expired - which a
    // project left in "Testing" does to every token after seven days.
    const detail =
      error === 'invalid_grant'
        ? 'Google no longer accepts this login'
        : str(b['error_description']) || error || 'Google rejected the login'
    throw new RefreshError(detail)
  }
  const secs = Number(b['expires_in'])
  const scope = str(b['scope'])
  return {
    accessToken: token,
    refreshToken: str(b['refresh_token']),
    expiresAt: now + (Number.isFinite(secs) && secs > 0 ? secs : 3600) * 1000,
    scopes: scope ? scope.split(/\s+/).filter(Boolean) : YOUTUBE_SCOPES
  }
}

async function tokenCall(params: Record<string, string>): Promise<TokenSet> {
  let res: Response
  try {
    res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString()
    })
  } catch (err) {
    // Unreachable says nothing about the token; the caller keeps it and retries.
    throw new RefreshError(`could not reach Google (${(err as Error).message})`, true)
  }
  const body = await res.json().catch(() => ({}))
  if (res.status >= 500) throw new RefreshError(`Google answered HTTP ${res.status}`, true)
  return readTokenSet(body)
}

export function exchangeCode(
  client: GoogleClient,
  code: string,
  verifier: string,
  redirectUri: string
): Promise<TokenSet> {
  return tokenCall({
    grant_type: 'authorization_code',
    code,
    code_verifier: verifier,
    redirect_uri: redirectUri,
    client_id: client.clientId.trim(),
    client_secret: client.clientSecret.trim()
  })
}

export function refreshGoogleTokens(client: GoogleClient, refreshToken: string): Promise<TokenSet> {
  return tokenCall({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    client_id: client.clientId.trim(),
    client_secret: client.clientSecret.trim()
  })
}

/** Ends the grant on Google's side. Best effort: a failure still disconnects locally. */
export async function revokeGoogleToken(token: string): Promise<void> {
  try {
    await fetch(REVOKE_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }).toString()
    })
  } catch {
    /* the local tokens are dropped either way */
  }
}

/** A YouTube Data API reply, with Google's error message when there is one. */
export async function youtubeApi(
  pathAndQuery: string,
  token: string,
  init: RequestInit = {}
): Promise<unknown> {
  const res = await fetch(`${API}${pathAndQuery}`, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/json',
      ...(init.body ? { 'content-type': 'application/json' } : {}),
      ...((init.headers as Record<string, string>) ?? {})
    }
  })
  const body = await res.json().catch(() => ({}))
  if (!res.ok) {
    const error = rec(rec(body)['error'])
    const reason = str(rec(list(error['errors'])[0])['reason'])
    const message = str(error['message']) || `HTTP ${res.status}`
    throw new Error(reason === 'liveStreamingNotEnabled' ? 'Live streaming is not enabled on this channel' : message)
  }
  return body
}

/** The channel a token belongs to, from `channels?mine=true`. */
export function readChannel(body: unknown): {
  userId: string
  login: string
  displayName: string
  avatarUrl?: string
} | null {
  const first = rec(list(rec(body)['items'])[0])
  const id = str(first['id'])
  if (!id) return null
  const snippet = rec(first['snippet'])
  const title = str(snippet['title'])
  const handle = str(snippet['customUrl']).replace(/^@/, '')
  return {
    userId: id,
    login: handle || id,
    displayName: title || handle || id,
    avatarUrl: str(rec(rec(snippet['thumbnails'])['default'])['url']) || undefined
  }
}

export interface IngestInfo {
  /** The key itself - `cdn.ingestionInfo.streamName`. */
  streamKey: string
  ingestUrl: string
  /** The key's name in YouTube Studio, to say which one was used. */
  name: string
}

/** Reads one entry of a `liveStreams` reply. */
export function readStream(item: unknown): IngestInfo | null {
  const s = rec(item)
  const info = rec(rec(s['cdn'])['ingestionInfo'])
  const streamKey = str(info['streamName'])
  if (!streamKey) return null
  return {
    streamKey,
    ingestUrl: str(info['ingestionAddress']),
    name: str(rec(s['snippet'])['title'])
  }
}

/** The stream the dashboard's "Stream now" broadcast is bound to, if any. */
export function readBoundStreamId(body: unknown): string {
  for (const item of list(rec(body)['items'])) {
    const id = str(rec(rec(item)['contentDetails'])['boundStreamId'])
    if (id) return id
  }
  return ''
}

/**
 * The key YouTube Studio's live dashboard is using.
 *
 * That dashboard is a "persistent" broadcast, bound to whichever key is chosen
 * in its Key menu - so reading the binding gives exactly the key YouTube is
 * listening on, which is the whole point: a key copied from somewhere else is
 * what left the stream invisible while Hydracast reported it live. A channel
 * that has never opened the dashboard has no such broadcast, and then its only
 * key, or its first, is used and named in the log.
 */
export async function fetchIngest(token: string): Promise<IngestInfo & { bound: boolean }> {
  const broadcasts = await youtubeApi(
    '/liveBroadcasts?part=contentDetails&broadcastType=persistent&mine=true&maxResults=5',
    token
  )
  const bound = readBoundStreamId(broadcasts)
  if (bound) {
    const streams = await youtubeApi(`/liveStreams?part=cdn,snippet&id=${encodeURIComponent(bound)}`, token)
    const info = readStream(list(rec(streams)['items'])[0])
    if (info) return { ...info, bound: true }
  }
  const all = await youtubeApi('/liveStreams?part=cdn,snippet&mine=true&maxResults=50', token)
  const info = list(rec(all)['items']).map(readStream).find(Boolean)
  if (!info) throw new Error('This channel has no stream key yet - open YouTube Studio > Go live once')
  return { ...info, bound: false }
}

/** The live chat of the broadcast that is on air now, or '' if none is. */
export function readActiveChat(body: unknown): { videoId: string; liveChatId: string } {
  for (const item of list(rec(body)['items'])) {
    const r = rec(item)
    const liveChatId = str(rec(r['snippet'])['liveChatId'])
    if (liveChatId) return { videoId: str(r['id']), liveChatId }
  }
  return { videoId: '', liveChatId: '' }
}

export async function fetchActiveChat(token: string): Promise<{ videoId: string; liveChatId: string }> {
  return readActiveChat(
    await youtubeApi('/liveBroadcasts?part=snippet&broadcastStatus=active&broadcastType=all', token)
  )
}

/** YouTube refuses chat messages over 200 characters. */
export const YOUTUBE_MAX_MESSAGE_LEN = 200

export async function sendChatMessage(token: string, liveChatId: string, text: string): Promise<void> {
  await youtubeApi('/liveChat/messages?part=snippet', token, {
    method: 'POST',
    body: JSON.stringify({
      snippet: {
        liveChatId,
        type: 'textMessageEvent',
        textMessageDetails: { messageText: text }
      }
    })
  })
}
