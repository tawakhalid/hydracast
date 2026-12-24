import type { AppConfig } from '@shared/types'

/**
 * Keeps the secrets in the settings file - stream keys, the YouTube API key,
 * the Twitch client secret and the local ingest key - out of it in plain text.
 *
 * On the way to disk they are lifted out of the config into one object, which
 * is sealed (Windows DPAPI through Electron's safeStorage in the app), and the
 * file keeps only blanks where they were. A copy of the file, a backup of it,
 * or something that reads it is left holding nothing that streams as you.
 * On the way back they are unsealed and put back where they came from.
 *
 * Pure, so it can be tested with a stand-in sealer.
 */
export interface Sealer {
  /** False when the OS cannot protect data for this user - then nothing is sealed. */
  available(): boolean
  seal(text: string): Buffer
  unseal(data: Buffer): string
}

interface PlatformSecrets {
  streamKey?: string
  youtubeApiKey?: string
  twitchClientSecret?: string
  oauthClientSecret?: string
}

interface Secrets {
  ingestKey?: string
  platforms: Record<string, PlatformSecrets>
}

/** Marks a file whose secrets are sealed, and in which format. */
const FORMAT = 1

const hasSecrets = (s: Secrets): boolean =>
  !!s.ingestKey || Object.values(s.platforms).some((p) => !!(p.streamKey || p.youtubeApiKey || p.twitchClientSecret || p.oauthClientSecret))

/** Lifts every secret out of a config, leaving blanks behind. */
function lift(config: AppConfig): { bare: AppConfig; secrets: Secrets } {
  const bare = structuredClone(config)
  const secrets: Secrets = { platforms: {} }
  if (bare.settings?.ingestKey) {
    secrets.ingestKey = bare.settings.ingestKey
    bare.settings.ingestKey = ''
  }
  for (const p of bare.platforms ?? []) {
    const kept: PlatformSecrets = {}
    if (p.streamKey) kept.streamKey = p.streamKey
    if (p.chat?.youtubeApiKey) kept.youtubeApiKey = p.chat.youtubeApiKey
    if (p.viewers?.twitchClientSecret) kept.twitchClientSecret = p.viewers.twitchClientSecret
    if (p.oauth?.clientSecret) kept.oauthClientSecret = p.oauth.clientSecret
    if (Object.keys(kept).length) secrets.platforms[p.id] = kept
    p.streamKey = ''
    if (p.chat) delete p.chat.youtubeApiKey
    if (p.viewers) delete p.viewers.twitchClientSecret
    if (p.oauth) delete p.oauth.clientSecret
  }
  return { bare, secrets }
}

/** Puts secrets back into a config they were lifted from. */
function restore(config: Partial<AppConfig>, secrets: Secrets): Partial<AppConfig> {
  const out = structuredClone(config)
  if (secrets.ingestKey && out.settings) out.settings.ingestKey = secrets.ingestKey
  for (const p of out.platforms ?? []) {
    const kept = secrets.platforms[p.id]
    if (!kept) continue
    if (kept.streamKey) p.streamKey = kept.streamKey
    if (kept.youtubeApiKey) p.chat = { ...p.chat, youtubeApiKey: kept.youtubeApiKey }
    if (kept.twitchClientSecret) p.viewers = { ...(p.viewers ?? {}), twitchClientSecret: kept.twitchClientSecret }
    if (kept.oauthClientSecret) p.oauth = { ...(p.oauth ?? {}), clientSecret: kept.oauthClientSecret }
  }
  return out
}

/** What is written to disk for `config`. Plain only when the OS offers no protection. */
export function toDisk(config: AppConfig, sealer: Sealer): Record<string, unknown> {
  if (!sealer.available()) return { ...config }
  const { bare, secrets } = lift(config)
  return { ...bare, sealed: sealer.seal(JSON.stringify(secrets)).toString('base64'), sealedFormat: FORMAT }
}

/**
 * Reads a file written by `toDisk`, or by an older version that kept
 * everything in plain text. `plain` says secrets were found unsealed and the
 * file should be rewritten at once; `lost` that sealed secrets could not be
 * opened - the file came from another PC or another Windows account - so they
 * have to be entered again.
 */
export function fromDisk(raw: Record<string, unknown>, sealer: Sealer): { config: Partial<AppConfig>; plain: boolean; lost: boolean } {
  const { sealed, sealedFormat: _format, ...rest } = raw
  const config = rest as Partial<AppConfig>
  if (typeof sealed !== 'string') {
    return { config, plain: hasSecrets(lift(config as AppConfig).secrets), lost: false }
  }
  try {
    const secrets = JSON.parse(sealer.unseal(Buffer.from(sealed, 'base64'))) as Partial<Secrets>
    return { config: restore(config, { ...secrets, platforms: secrets.platforms ?? {} }), plain: false, lost: false }
  } catch {
    return { config, plain: false, lost: true }
  }
}
