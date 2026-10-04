/**
 * What the desktop app talks to.
 *
 * The app signs in by showing a short code; its owner confirms that code in a
 * browser where they are already signed in, and the app is handed a token of
 * its own. No password is ever typed into the app.
 *
 * A pack that was paid for is only ever delivered here, to an account that
 * owns it, with a licence: a short signed statement of who may use it, on
 * which device, until when. The app keeps the pack encrypted and will not open
 * it without a licence that is still good - which is what lets it work offline
 * for a while without the pack becoming a file that can be passed around.
 */
import type { Env } from './index'
import { isAdmin, randomToken } from './auth'
import { AGREED_SQL } from './agree'

/** How many copies of Hydracast one account may be signed in on. */
export const MAX_DEVICES = 3
/** How long a licence lasts, and so how long purchased content works offline. */
export const LICENCE_DAYS = 7
const LINK_MINUTES = 10
const MAX_STUDIO_BYTES = 2 * 1024 * 1024
/** How many earlier versions of an account's scenes are kept to go back to. */
export const STUDIO_VERSIONS = 10
/**
 * Automatic saves come seconds apart while someone is editing. Within this
 * long of the version they started, they update it rather than start another,
 * so a busy evening cannot push yesterday's scenes out of the history.
 */
const AUTO_VERSION_MS = 60 * 60 * 1000

const encoder = new TextEncoder()
const b64 = (bytes: ArrayBuffer): string => btoa(String.fromCharCode(...new Uint8Array(bytes)))

async function sha256(text: string): Promise<string> {
  return b64(await crypto.subtle.digest('SHA-256', encoder.encode(text)))
}

const json = (body: unknown, status = 200): Response =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
const fail = (status: number, error: string): Response => json({ error }, status)

const tidy = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, max) : ''

export interface AppUser {
  id: string
  name: string
  avatar: string
  deviceId: string
  deviceName: string
  tokenHash: string
}

/** Who a request from the app is, by its bearer token. */
export async function appUser(request: Request, env: Env): Promise<AppUser | null> {
  const token = /^Bearer (.+)$/.exec(request.headers.get('authorization') ?? '')?.[1]
  if (!token) return null
  const tokenHash = await sha256(token)
  const row = await env.DB.prepare(
    `SELECT users.id, users.name, users.avatar, app_tokens.device_id AS deviceId,
       app_tokens.device_name AS deviceName FROM app_tokens
     JOIN users ON users.id = app_tokens.user_id WHERE app_tokens.token_hash = ?`
  )
    .bind(tokenHash)
    .first<{ id: string; name: string; avatar: string; deviceId: string; deviceName: string }>()
  return row ? { ...row, tokenHash } : null
}

/* -------------------------------------------------------------- linking ---*/

/** Unambiguous to read aloud or type: no 0/O, no 1/I/L. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'

export async function startLink(request: Request, env: Env): Promise<Response> {
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const deviceId = tidy(body.deviceId, 64)
  if (!/^[\w-]{8,64}$/.test(deviceId)) return fail(400, 'This copy of Hydracast did not identify itself')
  const code = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('')
  const pollToken = randomToken()
  await env.DB.batch([
    env.DB.prepare('DELETE FROM app_links WHERE expires_at < ?').bind(Date.now()),
    env.DB.prepare(
      'INSERT INTO app_links (code, poll_hash, device_id, device_name, expires_at) VALUES (?, ?, ?, ?, ?)'
    ).bind(code, await sha256(pollToken), deviceId, tidy(body.deviceName, 60) || 'This PC', Date.now() + LINK_MINUTES * 60_000)
  ])
  return json({
    code,
    pollToken,
    verifyUrl: `${new URL(request.url).origin}/link?code=${code}`,
    expiresIn: LINK_MINUTES * 60
  })
}

export interface PendingLink {
  code: string
  device_id: string
  device_name: string
  user_id: string | null
}

export const findLink = (env: Env, code: string): Promise<PendingLink | null> =>
  env.DB.prepare('SELECT code, device_id, device_name, user_id FROM app_links WHERE code = ? AND expires_at > ?')
    .bind(code.toUpperCase().replace(/[^A-Z0-9]/g, ''), Date.now())
    .first<PendingLink>()

/** The devices an account is signed in on. */
export const devicesOf = (env: Env, userId: string): Promise<{ device_id: string; device_name: string; last_seen: number }[]> =>
  env.DB.prepare('SELECT device_id, device_name, last_seen FROM app_tokens WHERE user_id = ? ORDER BY last_seen DESC')
    .bind(userId)
    .all<{ device_id: string; device_name: string; last_seen: number }>()
    .then((r) => r.results)

/**
 * The owner confirms a code in their browser. Null on success; otherwise why
 * not - most often that the account is already on as many PCs as it may be.
 */
export async function approveLink(env: Env, userId: string, link: PendingLink): Promise<string | null> {
  const devices = await devicesOf(env, userId)
  if (!devices.some((d) => d.device_id === link.device_id) && devices.length >= MAX_DEVICES) {
    return `This account is already signed in on ${MAX_DEVICES} PCs. Sign one out below, then try again.`
  }
  await env.DB.prepare('UPDATE app_links SET user_id = ? WHERE code = ?').bind(userId, link.code).run()
  return null
}

export async function pollLink(request: Request, env: Env): Promise<Response> {
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>
  const pollToken = tidy(body.pollToken, 100)
  if (!pollToken) return fail(400, 'Nothing to check')
  const link = await env.DB.prepare(
    'SELECT code, device_id, device_name, user_id, expires_at FROM app_links WHERE poll_hash = ?'
  )
    .bind(await sha256(pollToken))
    .first<PendingLink & { expires_at: number }>()
  if (!link || link.expires_at < Date.now()) return fail(410, 'That sign-in ran out of time. Start again.')
  if (!link.user_id) return json({ pending: true }, 202)

  const token = randomToken()
  const now = Date.now()
  await env.DB.batch([
    env.DB.prepare('DELETE FROM app_links WHERE code = ?').bind(link.code),
    // Signing in again on the same PC replaces its old token rather than adding a device.
    env.DB.prepare('DELETE FROM app_tokens WHERE user_id = ? AND device_id = ?').bind(link.user_id, link.device_id),
    env.DB.prepare(
      'INSERT INTO app_tokens (token_hash, user_id, device_id, device_name, created_at, last_seen) VALUES (?, ?, ?, ?, ?, ?)'
    ).bind(await sha256(token), link.user_id, link.device_id, link.device_name, now, now)
  ])
  const user = await env.DB.prepare('SELECT id, name, avatar FROM users WHERE id = ?').bind(link.user_id).first()
  return json({ token, user })
}

/* ------------------------------------------------------------- licences ---*/

let signingKey: Promise<CryptoKey> | null = null

function licenceKey(env: Env): Promise<CryptoKey> {
  if (!env.LICENSE_PRIVATE_KEY) throw new Error('The site has no licence key configured')
  signingKey ??= crypto.subtle.importKey(
    'pkcs8',
    Uint8Array.from(atob(env.LICENSE_PRIVATE_KEY), (c) => c.charCodeAt(0)),
    { name: 'Ed25519' },
    false,
    ['sign']
  )
  return signingKey
}

/** A signed statement that this account may use this pack on this device, for now. */
async function licence(env: Env, user: AppUser, packId: string): Promise<{ licence: string; signature: string }> {
  const now = Date.now()
  const statement = JSON.stringify({
    v: 1,
    user: user.id,
    pack: packId,
    device: user.deviceId,
    issued: now,
    expires: now + LICENCE_DAYS * 86400_000
  })
  const signature = await crypto.subtle.sign('Ed25519', await licenceKey(env), encoder.encode(statement))
  return { licence: statement, signature: b64(signature) }
}

interface OwnedPack {
  id: string
  owner_id: string
  name: string
  description: string
  category: string
  bytes: number
  price_cents: number
  status: string
  owner_name: string
}

/**
 * True when an account may use a pack: it made it, bought it, or it is free
 * and listed. A pack withdrawn from sale stays with those who bought it.
 */
export async function owns(env: Env, userId: string, pack: { id: string; owner_id: string; price_cents: number; status: string }): Promise<boolean> {
  if (pack.owner_id === userId || isAdmin(env, userId)) return true
  if (pack.price_cents === 0) return pack.status === 'approved'
  const bought = await env.DB.prepare("SELECT 1 FROM purchases WHERE user_id = ? AND pack_id = ? AND status = 'paid'")
    .bind(userId, pack.id)
    .first()
  return !!bought
}

const packFor = (env: Env, id: string): Promise<OwnedPack | null> =>
  env.DB.prepare(
    `SELECT packs.id, packs.owner_id, packs.name, packs.description, packs.category, packs.bytes,
            packs.price_cents, packs.status, users.name AS owner_name
     FROM packs JOIN users ON users.id = packs.owner_id WHERE packs.id = ?`
  )
    .bind(id)
    .first<OwnedPack>()

/* ------------------------------------------------------------------ API ---*/

export async function appApi(request: Request, env: Env, path: string): Promise<Response> {
  const method = request.method
  if (path === '/api/app/link/start' && method === 'POST') return startLink(request, env)
  if (path === '/api/app/link/poll' && method === 'POST') return pollLink(request, env)

  const user = await appUser(request, env)
  if (!user) return fail(401, 'Sign in to Hydracast again')
  const origin = new URL(request.url).origin
  // Seen-at is what the account page shows beside each PC.
  await env.DB.prepare('UPDATE app_tokens SET last_seen = ? WHERE token_hash = ?').bind(Date.now(), user.tokenHash).run()

  const agreed = !!(await env.DB.prepare(`SELECT ${AGREED_SQL} AS agreed FROM users WHERE users.id = ?`).bind(user.id).first<{ agreed: number }>())?.agreed

  if (path === '/api/app/me' && method === 'GET') {
    return json({ user: { id: user.id, name: user.name, avatar: user.avatar }, licenceDays: LICENCE_DAYS, agreed })
  }

  if (path === '/api/app/signout' && method === 'POST') {
    await env.DB.prepare('DELETE FROM app_tokens WHERE token_hash = ?').bind(user.tokenHash).run()
    return json({ ok: true })
  }

  // Everything else waits until the account has accepted the current terms.
  if (!agreed) {
    return fail(403, `Accept the Terms of Service at ${origin}/agree to keep using your account in Hydracast`)
  }

  if (path === '/api/app/library' && method === 'GET') {
    const { results } = await env.DB.prepare(
      `SELECT packs.id, packs.owner_id, packs.name, packs.description, packs.category, packs.bytes,
              packs.price_cents, packs.status, users.name AS owner_name
       FROM packs JOIN users ON users.id = packs.owner_id
       WHERE packs.has_pack = 1 AND (
             packs.owner_id = ?1
          OR packs.id IN (SELECT pack_id FROM purchases WHERE user_id = ?1 AND status = 'paid')
          OR (packs.status = 'approved' AND packs.price_cents = 0
              AND packs.id IN (SELECT pack_id FROM saved_packs WHERE user_id = ?1)))
       ORDER BY packs.created_at DESC LIMIT 500`
    )
      .bind(user.id)
      .all<OwnedPack>()
    return json({
      packs: results.map((pack) => ({
        id: pack.id,
        name: pack.name,
        description: pack.description,
        category: pack.category,
        creator: pack.owner_name,
        bytes: pack.bytes,
        mine: pack.owner_id === user.id,
        paid: pack.price_cents > 0,
        preview: `${origin}/packs/${pack.id}/preview`
      }))
    })
  }

  const file = /^\/api\/app\/packs\/([0-9a-f-]{36})$/.exec(path)
  if (file && method === 'GET') {
    const pack = await packFor(env, file[1])
    if (!pack || !(await owns(env, user.id, pack))) return fail(403, 'This pack is not in your library')
    const object = await env.PACKS.get(`packs/${pack.id}.hydrapack`)
    if (!object) return fail(404, 'This pack is no longer available')
    const signed = await licence(env, user, pack.id)
    return new Response(object.body, {
      headers: {
        'content-type': 'application/octet-stream',
        'content-length': String(object.size),
        'x-hydracast-licence': btoa(signed.licence),
        'x-hydracast-signature': signed.signature,
        'cache-control': 'no-store'
      }
    })
  }

  // Fresh licences for packs already on this PC, asked for whenever it is online.
  if (path === '/api/app/licences' && method === 'POST') {
    const body = (await request.json().catch(() => ({}))) as { packs?: unknown }
    const ids = (Array.isArray(body.packs) ? body.packs : []).filter((id): id is string => typeof id === 'string').slice(0, 200)
    const licences: Record<string, { licence: string; signature: string }> = {}
    const revoked: string[] = []
    for (const id of ids) {
      const pack = /^[0-9a-f-]{36}$/.test(id) ? await packFor(env, id) : null
      if (pack && (await owns(env, user.id, pack))) licences[id] = await licence(env, user, id)
      else revoked.push(id)
    }
    return json({ licences, revoked })
  }

  // Earlier versions of the scenes, newest first, and any one of them in full.
  if (path === '/api/app/studio/versions' && method === 'GET') {
    return json({ versions: (await studioVersions(env, user.id)).map(({ key: _key, ...version }) => version) })
  }
  const version = /^\/api\/app\/studio\/versions\/(\d{13})$/.exec(path)
  if (version && method === 'GET') {
    const object = await env.PACKS.get(versionKey(user.id, version[1]))
    if (!object) return fail(404, 'That version is no longer kept')
    return new Response(object.body, { headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } })
  }

  // The account's scenes and sources, kept so a new PC starts where the last one left off.
  if (path === '/api/app/studio') {
    const key = `studio/${user.id}.json`
    if (method === 'GET') {
      const object = await env.PACKS.get(key)
      if (!object) return fail(404, 'Nothing has been saved yet')
      return new Response(object.body, {
        headers: {
          'content-type': 'application/json',
          'x-hydracast-saved': object.customMetadata?.saved ?? '0',
          'x-hydracast-device': object.customMetadata?.device ?? '',
          'cache-control': 'no-store'
        }
      })
    }
    if (method === 'PUT') {
      if (Number(request.headers.get('content-length') ?? 0) > MAX_STUDIO_BYTES) return fail(413, 'That is too large to save')
      const text = await request.text()
      if (text.length > MAX_STUDIO_BYTES) return fail(413, 'That is too large to save')
      try {
        const parsed = JSON.parse(text) as unknown
        if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as { scenes?: unknown }).scenes)) throw new Error()
      } catch {
        return fail(400, 'That is not a studio')
      }
      // Older copies of the app say nothing, and they save on every change.
      const kind = request.headers.get('x-hydracast-backup') === 'manual' ? 'manual' : 'auto'
      try {
        const saved = await saveStudio(env, user, key, text, kind)
        return json({ saved })
      } catch {
        return fail(503, 'File storage is not available right now')
      }
    }
  }

  return fail(404, 'Hydracast asked for something the site does not have')
}

/* ------------------------------------------------------- scene versions ---*/

/** A saved version of an account's scenes, as the app lists them. */
interface StudioVersion {
  key: string
  /** When the version was started; also its name. */
  id: string
  /** When it was last written. */
  saved: number
  device: string
  deviceName: string
  /** `auto` saves as things change; `manual` was asked for; `earlier` is a backup from before versions were kept. */
  kind: 'auto' | 'manual' | 'earlier'
  scenes: number
  bytes: number
}

const versionKey = (user: string, id: string): string => `studio/${user}/${id}.json`

async function studioVersions(env: Env, user: string): Promise<StudioVersion[]> {
  // `include` is missing from the bundled types but is what makes R2 return the metadata.
  const listed = await env.PACKS.list({ prefix: `studio/${user}/`, include: ['customMetadata'], limit: 1000 } as R2ListOptions)
  const versions: StudioVersion[] = []
  for (const object of listed.objects) {
    const id = /\/(\d{13})\.json$/.exec(object.key)?.[1]
    if (!id) continue
    const meta = object.customMetadata ?? {}
    versions.push({
      key: object.key,
      id,
      saved: Number(meta.saved) || Number(id),
      device: meta.device ?? '',
      deviceName: meta.deviceName ?? '',
      kind: meta.kind === 'manual' || meta.kind === 'earlier' ? meta.kind : 'auto',
      scenes: Number(meta.scenes) || 0,
      bytes: object.size
    })
  }
  return versions.sort((a, b) => b.id.localeCompare(a.id))
}

const sceneCount = (text: string): number => {
  try {
    const scenes = (JSON.parse(text) as { scenes?: unknown }).scenes
    return Array.isArray(scenes) ? scenes.length : 0
  } catch {
    return 0
  }
}

/**
 * Saves the scenes as the latest, and as a version that can be gone back to.
 * The latest stays where it always was, for copies of the app that know
 * nothing of versions.
 */
async function saveStudio(env: Env, user: AppUser, key: string, text: string, kind: 'auto' | 'manual'): Promise<number> {
  const saved = Date.now()
  let versions = await studioVersions(env, user.id)

  // The single backup kept before versions existed is the first of them, not lost to the next save.
  if (!versions.length) {
    const before = await env.PACKS.get(key)
    if (before) {
      const old = await before.text()
      const at = Number(before.customMetadata?.saved) || before.uploaded.getTime()
      const id = String(Math.min(at, saved - 1)).padStart(13, '0')
      await env.PACKS.put(versionKey(user.id, id), old, {
        httpMetadata: { contentType: 'application/json' },
        customMetadata: { saved: String(at), device: before.customMetadata?.device ?? '', deviceName: '', kind: 'earlier', scenes: String(sceneCount(old)) }
      })
      versions = await studioVersions(env, user.id)
    }
  }

  const newest = versions[0]
  const carryOn =
    kind === 'auto' && newest?.kind === 'auto' && newest.device === user.deviceId && saved - Number(newest.id) < AUTO_VERSION_MS
  // A version is named for when it started; two in the same millisecond still get a name each.
  const id = carryOn ? newest.id : String(newest && saved <= Number(newest.id) ? Number(newest.id) + 1 : saved)
  const metadata = {
    saved: String(saved),
    device: user.deviceId,
    deviceName: user.deviceName,
    kind,
    scenes: String(sceneCount(text))
  }
  await env.PACKS.put(versionKey(user.id, id), text, { httpMetadata: { contentType: 'application/json' }, customMetadata: metadata })
  await env.PACKS.put(key, text, {
    httpMetadata: { contentType: 'application/json' },
    customMetadata: { saved: String(saved), device: user.deviceId }
  })

  const kept = carryOn ? versions : [{ id } as StudioVersion, ...versions]
  const gone = kept.slice(STUDIO_VERSIONS).map((v) => v.key)
  if (gone.length) await env.PACKS.delete(gone)
  return saved
}
