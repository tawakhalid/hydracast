/**
 * Records that someone agreed to a legal document, in a form that can be
 * shown later to prove it: the exact version, a SHA-256 of the exact text, the
 * moment, where it came from - and the site's Ed25519 signature over all of it,
 * so the record cannot be quietly edited.
 */
import type { Env } from './index'
import type { DocId } from './legal'
import { DOCS, REQUIRED } from './legal'

const encoder = new TextEncoder()
const hex = (bytes: ArrayBuffer): string => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('')
const b64 = (bytes: ArrayBuffer): string => btoa(String.fromCharCode(...new Uint8Array(bytes)))

/** The fingerprint of a document exactly as it is shown. */
export async function docHash(id: DocId): Promise<string> {
  const doc = DOCS[id]
  return hex(await crypto.subtle.digest('SHA-256', encoder.encode(`${doc.id}\n${doc.version}\n${doc.title}\n${doc.body.value}`)))
}

let signer: Promise<CryptoKey> | null = null
let publicKey: Promise<string> | null = null

const keyBytes = (env: Env): Uint8Array => Uint8Array.from(atob(env.LICENSE_PRIVATE_KEY ?? ''), (c) => c.charCodeAt(0))

/** The site's signing key - the one that signs pack licences. */
function signingKey(env: Env): Promise<CryptoKey> {
  signer ??= crypto.subtle.importKey('pkcs8', keyBytes(env), { name: 'Ed25519' }, false, ['sign'])
  return signer
}

/** The public half, base64url, for anyone who wants to check a record. */
export function signingPublicKey(env: Env): Promise<string> {
  if (!env.LICENSE_PRIVATE_KEY) return Promise.resolve('')
  publicKey ??= crypto.subtle
    .importKey('pkcs8', keyBytes(env), { name: 'Ed25519' }, true, ['sign'])
    .then((key) => crypto.subtle.exportKey('jwk', key))
    .then((jwk) => (jwk as JsonWebKey).x ?? '')
  return publicKey
}

export type Via = 'signup' | 'web' | 'upload' | 'payouts'

/** Records agreement to each of `ids` at their current versions. */
export async function recordAgreement(
  request: Request,
  env: Env,
  userId: string,
  ids: DocId[],
  via: Via,
  extra: { age?: 'adult' | 'guardian' | ''; subject?: string } = {}
): Promise<void> {
  const at = Date.now()
  const ip = request.headers.get('cf-connecting-ip') ?? ''
  const userAgent = (request.headers.get('user-agent') ?? '').slice(0, 300)
  const rows = []
  for (const id of ids) {
    const record = {
      kind: 'hydracast-agreement',
      v: 1,
      id: crypto.randomUUID(),
      user: userId,
      document: id,
      title: DOCS[id].title,
      version: DOCS[id].version,
      sha256: await docHash(id),
      acceptedAt: new Date(at).toISOString(),
      ip,
      userAgent,
      via,
      age: extra.age ?? '',
      subject: extra.subject ?? ''
    }
    const statement = JSON.stringify(record)
    const signature = env.LICENSE_PRIVATE_KEY
      ? b64(await crypto.subtle.sign('Ed25519', await signingKey(env), encoder.encode(statement)))
      : ''
    rows.push(
      env.DB.prepare(
        `INSERT INTO agreements (id, user_id, document, version, text_sha256, accepted_at, ip, user_agent, via, age, subject, statement, signature)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(record.id, userId, id, record.version, record.sha256, at, ip, userAgent, via, record.age, record.subject, statement, signature)
    )
  }
  if (rows.length) await env.DB.batch(rows)
}

/** SQL that is 1 when the user has accepted every required document at its current version. */
export const AGREED_SQL = `(SELECT COUNT(DISTINCT document) FROM agreements
  WHERE agreements.user_id = users.id AND (${REQUIRED.map((id) => `(document = '${id}' AND version = '${DOCS[id].version}')`).join(' OR ')})) = ${REQUIRED.length}`

/** Whether someone has accepted the creator terms at their current version, and as what age. */
export async function creatorAgreement(env: Env, userId: string): Promise<{ age: string } | null> {
  return env.DB.prepare(
    "SELECT age FROM agreements WHERE user_id = ? AND document = 'creator' AND version = ? ORDER BY (age = 'adult') DESC, accepted_at DESC LIMIT 1"
  )
    .bind(userId, DOCS.creator.version)
    .first<{ age: string }>()
}
