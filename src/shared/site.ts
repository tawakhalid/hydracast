/**
 * Where Hydracast's account site is, and how the app recognises what it signs.
 *
 * The public key is the other half of the site's LICENSE_PRIVATE_KEY. The app
 * can check a licence with it but cannot make one, which is the point: only
 * the site can say an account owns a pack.
 */
export const DEFAULT_SITE_URL = 'https://hydracast.space'

/**
 * Where a donation to the developer goes: a PayPal.Me link. Empty, neither the
 * site nor the app offers one.
 */
export const DONATE_URL = 'https://paypal.me/tawakhalid'

/** Ed25519, SPKI, base64. Replace together with the site's private key. */
export const LICENCE_PUBLIC_KEY = 'MCowBQYDK2VwAyEAti87Dqsu9J169gMPv8s6reWzgquk7IRGvHp8XdWsJsk='

/** A signed statement that an account may use a pack on a device, until a time. */
export interface Licence {
  v: number
  user: string
  pack: string
  device: string
  issued: number
  expires: number
}

export interface AccountUser {
  id: string
  name: string
  avatar: string
}

/** How the backup of scenes to the account is doing. */
export type SyncState = 'off' | 'saved' | 'saving' | 'retrying'

/** What the app shows about the account it is signed in to. */
export interface AccountState {
  user: AccountUser | null
  /** A sign-in under way: the code to confirm in the browser. */
  linking: { code: string; verifyUrl: string } | null
  sync: SyncState
  /** When the scenes were last saved to the account. */
  syncedAt: number | null
  /** The last thing that went wrong, in words. */
  error: string
  siteUrl: string
  /** Whether every change is sent to the account. Off, nothing goes until asked for. */
  autoBackup: boolean
}

/** One of the earlier versions of the scenes the account keeps. */
export interface StudioVersion {
  id: string
  /** When it was last written, ms. */
  saved: number
  device: string
  deviceName: string
  /** `earlier` is the one backup kept from before versions were. */
  kind: 'auto' | 'manual' | 'earlier'
  scenes: number
  bytes: number
}

/** A pack the account owns, as the app's library lists it. */
export interface LibraryPack {
  id: string
  name: string
  description: string
  category: string
  creator: string
  bytes: number
  mine: boolean
  paid: boolean
}

/** How a source refers to a file kept in the vault rather than on disk. */
export const VAULT_PREFIX = 'vault://'

export const isVaultPath = (file: string | undefined): boolean => !!file && file.startsWith(VAULT_PREFIX)

export function vaultPath(pack: string, asset: string, name: string): string {
  const safe = (name.split(/[\\/]/).pop() ?? 'file').replace(/[^\w.\- ]+/g, '_').slice(-80)
  return `${VAULT_PREFIX}${pack}/${asset}/${safe}`
}

export function parseVaultPath(file: string): { pack: string; asset: string } | null {
  const m = /^vault:\/\/([0-9a-f-]{36})\/(a\d{1,5})\/[^/\\]+$/.exec(file)
  return m ? { pack: m[1], asset: m[2] } : null
}
