/**
 * Accounts and sessions.
 *
 * Someone signs in with Twitch, Google or Kick, or with an email and a
 * password. Each of those opens one account, and an account can have several
 * attached. They are never merged by email address: a password account's
 * address is not proven when the account is made, so treating a matching
 * address as "the same person" would hand an account to whoever typed it
 * first. Whoever can read mail at that address can reset its password.
 */
import type { Env } from './index'
import type { Viewer } from './html'

const SESSION_COOKIE = 'hc_session'
const OAUTH_COOKIE = 'hc_oauth'
const SESSION_DAYS = 30
/** The most Workers will run PBKDF2 for. */
const PBKDF2_ROUNDS = 100_000
const MAX_FAILURES = 8
const LOCK_MS = 15 * 60 * 1000

const encoder = new TextEncoder()

const base64url = (bytes: ArrayBuffer | Uint8Array): string =>
  btoa(String.fromCharCode(...new Uint8Array(bytes as ArrayBuffer)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')

const fromBase64url = (text: string): Uint8Array =>
  Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))

export const randomToken = (bytes = 32): string => base64url(crypto.getRandomValues(new Uint8Array(bytes)))

async function sha256(text: string): Promise<string> {
  return base64url(await crypto.subtle.digest('SHA-256', encoder.encode(text)))
}

export function readCookie(request: Request, name: string): string {
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const [key, ...rest] = part.trim().split('=')
    if (key === name) return rest.join('=')
  }
  return ''
}

/** HttpOnly always; Secure everywhere but a local `wrangler dev`. */
function cookie(request: Request, name: string, value: string, maxAge: number): string {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : ''
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`
}

/* ------------------------------------------------------------- sessions ---*/

export async function startSession(request: Request, env: Env, userId: string): Promise<string> {
  const token = randomToken()
  const expires = Date.now() + SESSION_DAYS * 86400_000
  await env.DB.batch([
    env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(Date.now()),
    env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)').bind(
      await sha256(token),
      userId,
      expires
    )
  ])
  return cookie(request, SESSION_COOKIE, token, SESSION_DAYS * 86400)
}

export async function endSession(request: Request, env: Env): Promise<string> {
  const token = readCookie(request, SESSION_COOKIE)
  if (token) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256(token)).run()
  return cookie(request, SESSION_COOKIE, '', 0)
}

export const isAdmin = (env: Env, userId: string): boolean =>
  (env.ADMIN_USER_IDS ?? '')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean)
    .includes(userId)

export async function currentViewer(request: Request, env: Env): Promise<Viewer | null> {
  const token = readCookie(request, SESSION_COOKIE)
  if (!token) return null
  const row = await env.DB.prepare(
    `SELECT users.id, users.name, users.avatar FROM sessions
     JOIN users ON users.id = sessions.user_id
     WHERE sessions.token_hash = ? AND sessions.expires_at > ?`
  )
    .bind(await sha256(token), Date.now())
    .first<{ id: string; name: string; avatar: string }>()
  return row ? { ...row, admin: isAdmin(env, row.id) } : null
}

/**
 * True when a form post came from one of our own pages. The session cookie is
 * SameSite=Lax, which already keeps it off cross-site posts; this is the
 * second lock on the same door.
 */
export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin')
  if (origin) return origin === new URL(request.url).origin
  const site = request.headers.get('sec-fetch-site')
  return site === 'same-origin' || site === 'none'
}

/* ------------------------------------------------------------ passwords ---*/

async function derive(password: string, salt: Uint8Array, rounds: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveBits'])
  return new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: rounds }, key, 256)
  )
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  return `pbkdf2$${PBKDF2_ROUNDS}$${base64url(salt)}$${base64url(await derive(password, salt, PBKDF2_ROUNDS))}`
}

export async function checkPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, rounds, salt, hash] = stored.split('$')
  if (scheme !== 'pbkdf2' || !salt || !hash) return false
  const expected = fromBase64url(hash)
  const actual = await derive(password, fromBase64url(salt), Number(rounds))
  // Compared in full whatever differs, so the time taken says nothing.
  let difference = expected.length ^ actual.length
  for (let i = 0; i < expected.length; i++) difference |= expected[i] ^ (actual[i] ?? 0)
  return difference === 0
}

export const normaliseEmail = (email: string): string => email.trim().toLowerCase()

export const validEmail = (email: string): boolean => /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(email)

/** Null when another attempt is allowed; otherwise why not. */
export async function throttled(env: Env, key: string): Promise<string | null> {
  const row = await env.DB.prepare('SELECT count, reset_at FROM login_attempts WHERE key = ?')
    .bind(key)
    .first<{ count: number; reset_at: number }>()
  if (row && row.reset_at > Date.now() && row.count >= MAX_FAILURES) {
    return 'Too many attempts. Wait a quarter of an hour and try again.'
  }
  return null
}

export async function noteFailure(env: Env, key: string): Promise<void> {
  const now = Date.now()
  await env.DB.prepare(
    `INSERT INTO login_attempts (key, count, reset_at) VALUES (?1, 1, ?2)
     ON CONFLICT (key) DO UPDATE SET
       count = CASE WHEN reset_at < ?3 THEN 1 ELSE count + 1 END,
       reset_at = CASE WHEN reset_at < ?3 THEN ?2 ELSE reset_at END`
  )
    .bind(key, now + LOCK_MS, now)
    .run()
}

export const clearFailures = (env: Env, key: string): Promise<unknown> =>
  env.DB.prepare('DELETE FROM login_attempts WHERE key = ?').bind(key).run()

/* ------------------------------------------------------- password reset ---*/

export const RESET_MINUTES = 60

/** A new link to choose a password with. Any earlier one for the account stops working. */
export async function issueReset(env: Env, userId: string): Promise<string> {
  const token = randomToken()
  const now = Date.now()
  await env.DB.batch([
    env.DB.prepare('DELETE FROM password_resets WHERE user_id = ? OR expires_at < ?').bind(userId, now),
    env.DB.prepare('INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES (?, ?, ?)').bind(
      await sha256(token),
      userId,
      now + RESET_MINUTES * 60_000
    )
  ])
  return token
}

/** The account a reset link is for, while it still works. */
export async function resetFor(env: Env, token: string): Promise<{ id: string; email: string } | null> {
  if (!token || token.length > 100) return null
  return env.DB.prepare(
    `SELECT users.id, users.email FROM password_resets
     JOIN users ON users.id = password_resets.user_id
     WHERE password_resets.token_hash = ? AND password_resets.expires_at > ? AND users.email IS NOT NULL`
  )
    .bind(await sha256(token), Date.now())
    .first<{ id: string; email: string }>()
}

/**
 * Sets the new password and spends the link. Every session on the site is
 * ended too: whoever knew the old password is signed out wherever they are.
 */
export async function finishReset(env: Env, user: { id: string; email: string }, hash: string): Promise<void> {
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET password = ? WHERE id = ?').bind(hash, user.id),
    env.DB.prepare('DELETE FROM password_resets WHERE user_id = ?').bind(user.id),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(user.id),
    env.DB.prepare('DELETE FROM login_attempts WHERE key = ?').bind(`email:${user.email}`)
  ])
}

/* ---------------------------------------------------------------- OAuth ---*/

export type ProviderName = 'twitch' | 'google' | 'kick'

interface Provider {
  label: string
  authorize: string
  token: string
  scope: string
  id: (env: Env) => string | undefined
  secret: (env: Env) => string | undefined
  /** Who a fresh access token belongs to. */
  profile: (token: string, env: Env) => Promise<{ subject: string; name: string; avatar: string } | null>
}

const text = (value: unknown): string => (typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '')
const httpsOnly = (url: string): string => (/^https:\/\//i.test(url) ? url.slice(0, 500) : '')

export const PROVIDERS: Record<ProviderName, Provider> = {
  twitch: {
    label: 'Twitch',
    authorize: 'https://id.twitch.tv/oauth2/authorize',
    token: 'https://id.twitch.tv/oauth2/token',
    scope: '',
    id: (env) => env.TWITCH_CLIENT_ID,
    secret: (env) => env.TWITCH_CLIENT_SECRET,
    profile: async (token, env) => {
      const res = await fetch('https://api.twitch.tv/helix/users', {
        headers: { authorization: `Bearer ${token}`, 'client-id': env.TWITCH_CLIENT_ID ?? '' }
      })
      if (!res.ok) return null
      const user = ((await res.json()) as { data?: Record<string, unknown>[] }).data?.[0]
      if (!user || !text(user.id)) return null
      return {
        subject: text(user.id),
        name: text(user.display_name) || text(user.login),
        avatar: httpsOnly(text(user.profile_image_url))
      }
    }
  },
  google: {
    label: 'Google',
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    scope: 'openid profile',
    id: (env) => env.GOOGLE_CLIENT_ID,
    secret: (env) => env.GOOGLE_CLIENT_SECRET,
    profile: async (token) => {
      const res = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: { authorization: `Bearer ${token}` }
      })
      if (!res.ok) return null
      const user = (await res.json()) as Record<string, unknown>
      if (!text(user.sub)) return null
      return { subject: text(user.sub), name: text(user.name), avatar: httpsOnly(text(user.picture)) }
    }
  },
  kick: {
    label: 'Kick',
    authorize: 'https://id.kick.com/oauth/authorize',
    token: 'https://id.kick.com/oauth/token',
    scope: 'user:read',
    id: (env) => env.KICK_CLIENT_ID,
    secret: (env) => env.KICK_CLIENT_SECRET,
    profile: async (token) => {
      const res = await fetch('https://api.kick.com/public/v1/users', {
        headers: { authorization: `Bearer ${token}`, accept: 'application/json' }
      })
      if (!res.ok) return null
      const user = ((await res.json()) as { data?: Record<string, unknown>[] }).data?.[0]
      if (!user || !text(user.user_id)) return null
      return { subject: text(user.user_id), name: text(user.name), avatar: httpsOnly(text(user.profile_picture)) }
    }
  }
}

/** The providers that have been given credentials, in the order they are offered. */
export const enabledProviders = (env: Env): ProviderName[] =>
  (Object.keys(PROVIDERS) as ProviderName[]).filter((name) => PROVIDERS[name].id(env) && PROVIDERS[name].secret(env))

const callbackUrl = (request: Request, name: ProviderName): string =>
  `${new URL(request.url).origin}/auth/${name}/callback`

/** Sends the browser to the provider, remembering what to expect back. */
export async function beginOAuth(request: Request, env: Env, name: ProviderName, next: string): Promise<Response> {
  const provider = PROVIDERS[name]
  const state = randomToken(16)
  // PKCE throughout: Kick requires it, Google honours it, Twitch ignores it.
  const verifier = randomToken(48)
  const challenge = base64url(await crypto.subtle.digest('SHA-256', encoder.encode(verifier)))
  const url = new URL(provider.authorize)
  url.searchParams.set('client_id', provider.id(env) ?? '')
  url.searchParams.set('redirect_uri', callbackUrl(request, name))
  url.searchParams.set('response_type', 'code')
  if (provider.scope) url.searchParams.set('scope', provider.scope)
  url.searchParams.set('state', state)
  url.searchParams.set('code_challenge', challenge)
  url.searchParams.set('code_challenge_method', 'S256')
  return new Response(null, {
    status: 302,
    headers: {
      location: url.toString(),
      'set-cookie': cookie(request, OAUTH_COOKIE, `${name}.${state}.${verifier}.${encodeURIComponent(next)}`, 600),
      'cache-control': 'no-store'
    }
  })
}

/**
 * Finishes a provider login: checks the state it was started with, trades the
 * code for a token and asks the provider who that is. The token is used for
 * that one question and then dropped - the site never acts on anyone's behalf.
 */
export async function finishOAuth(
  request: Request,
  env: Env,
  name: ProviderName
): Promise<{ subject: string; name: string; avatar: string } | string> {
  const provider = PROVIDERS[name]
  const url = new URL(request.url)
  const [cookieName, state, verifier] = readCookie(request, OAUTH_COOKIE).split('.')
  if (url.searchParams.get('error')) return `${provider.label} sign-in was cancelled.`
  const code = url.searchParams.get('code')
  if (!code || !state || cookieName !== name || url.searchParams.get('state') !== state) {
    return 'That sign-in link has expired. Start again.'
  }
  const res = await fetch(provider.token, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: provider.id(env) ?? '',
      client_secret: provider.secret(env) ?? '',
      redirect_uri: callbackUrl(request, name),
      code,
      code_verifier: verifier ?? ''
    })
  })
  if (!res.ok) return `${provider.label} would not complete the sign-in. Try again.`
  const token = text(((await res.json().catch(() => ({}))) as Record<string, unknown>).access_token)
  const profile = token ? await provider.profile(token, env).catch(() => null) : null
  return profile ?? `${provider.label} did not say who you are. Try again.`
}

/** Where the sign-in was started from, to go back to once it is done. */
export function oauthNext(request: Request): string {
  try {
    return decodeURIComponent(readCookie(request, OAUTH_COOKIE).split('.')[3] ?? '')
  } catch {
    return ''
  }
}

export const clearOAuthCookie = (request: Request): string => cookie(request, OAUTH_COOKIE, '', 0)

export const cleanName = (name: string, fallback = 'Creator'): string =>
  name.replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 40) || fallback
