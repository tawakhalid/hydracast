import crypto from 'crypto'
import fs from 'fs'
import path from 'path'
import type { Pack } from '@shared/pack'
import type { Licence } from '@shared/site'
import { parseVaultPath, vaultPath } from '@shared/site'

/**
 * Where packs that came through an account are kept.
 *
 * Nothing in here is a file anyone can use by copying it. Each asset is
 * encrypted with a key that is itself sealed by Windows to this user on this
 * PC, so the folder moved to another machine is noise. And an asset is only
 * ever opened for the account its licence names, on the device it names, while
 * that licence is in date - the licence being a statement signed by the site,
 * which the app can check but not forge.
 *
 * This stops a pack being passed around. It does not stop someone who takes
 * the running program apart; nothing that has to show a picture on this PC can.
 */

/** The kinds of file a source can show - the only kinds ever written. */
const ALLOWED = /\.(png|jpe?g|gif|webp|bmp|svg|mp4|m4v|mov|webm|mkv|ogv|mp3|wav|ogg|m4a|aac|flac|opus|txt|log|csv|json|md)$/i

/** Seals and unseals the vault key. Electron's safeStorage in the app. */
export interface KeySeal {
  seal(key: Buffer): Buffer
  unseal(sealed: Buffer): Buffer
}

/** Who is using the app right now. */
export interface Holder {
  user: string
  device: string
}

/** Checks a licence against the site's public key. Null when it is not genuine. */
export function verifyLicence(statement: string, signature: string, publicKey: string): Licence | null {
  try {
    const key = crypto.createPublicKey({ key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' })
    if (!crypto.verify(null, Buffer.from(statement, 'utf-8'), key, Buffer.from(signature, 'base64'))) return null
    const licence = JSON.parse(statement) as Licence
    return typeof licence.user === 'string' && typeof licence.pack === 'string' && typeof licence.expires === 'number'
      ? licence
      : null
  } catch {
    return null
  }
}

export class Vault {
  private key: Buffer | null = null

  constructor(
    private root: string,
    private seal: KeySeal,
    private publicKey: string,
    private holder: () => Holder | null,
    private now: () => number = Date.now
  ) {}

  private vaultKey(): Buffer {
    if (this.key) return this.key
    const file = path.join(this.root, 'key.bin')
    fs.mkdirSync(this.root, { recursive: true })
    if (fs.existsSync(file)) {
      this.key = this.seal.unseal(fs.readFileSync(file))
    } else {
      this.key = crypto.randomBytes(32)
      fs.writeFileSync(file, this.seal.seal(this.key))
    }
    if (this.key.length !== 32) throw new Error('The vault key could not be opened on this PC')
    return this.key
  }

  private dir(pack: string): string {
    if (!/^[0-9a-f-]{36}$/.test(pack)) throw new Error('Not a pack')
    return path.join(this.root, pack)
  }

  /** `label` is bound into the encryption, so one asset cannot be swapped for another. */
  private encrypt(data: Buffer, label: string): Buffer {
    const iv = crypto.randomBytes(12)
    const cipher = crypto.createCipheriv('aes-256-gcm', this.vaultKey(), iv)
    cipher.setAAD(Buffer.from(label))
    const body = Buffer.concat([cipher.update(data), cipher.final()])
    return Buffer.concat([iv, cipher.getAuthTag(), body])
  }

  private decrypt(sealed: Buffer, label: string): Buffer {
    const decipher = crypto.createDecipheriv('aes-256-gcm', this.vaultKey(), sealed.subarray(0, 12))
    decipher.setAAD(Buffer.from(label))
    decipher.setAuthTag(sealed.subarray(12, 28))
    return Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()])
  }

  /** Why a pack cannot be used right now, or null when it can. */
  blocked(pack: string): string | null {
    const holder = this.holder()
    if (!holder) return 'Sign in to your Hydracast account to use this pack'
    let saved: { licence: string; signature: string }
    try {
      saved = JSON.parse(fs.readFileSync(path.join(this.dir(pack), 'licence.json'), 'utf-8'))
    } catch {
      return 'This pack is not in your library on this PC'
    }
    const licence = verifyLicence(saved.licence, saved.signature, this.publicKey)
    if (!licence || licence.pack !== pack) return 'This pack has no valid licence'
    if (licence.user !== holder.user) return 'This pack belongs to a different account'
    if (licence.device !== holder.device) return 'This pack was licensed to a different PC'
    if (licence.expires < this.now()) return 'Go online to refresh this pack - it has been offline too long'
    return null
  }

  /** Replaces a pack's licence with a fresh one, if the fresh one is genuine. */
  setLicence(pack: string, licence: string, signature: string): boolean {
    const checked = verifyLicence(licence, signature, this.publicKey)
    if (!checked || checked.pack !== pack) return false
    fs.mkdirSync(this.dir(pack), { recursive: true })
    fs.writeFileSync(path.join(this.dir(pack), 'licence.json'), JSON.stringify({ licence, signature }), 'utf-8')
    return true
  }

  /** The site no longer says this account owns the pack. Its files stay, unusable. */
  revoke(pack: string): void {
    fs.rmSync(path.join(this.dir(pack), 'licence.json'), { force: true })
  }

  /**
   * Puts a delivered pack's files in the vault. Answers with what each source
   * should point at in place of the pack's own asset ids.
   */
  store(packId: string, pack: Pack, licence: string, signature: string): Record<string, string> {
    if (!this.setLicence(packId, licence, signature)) throw new Error('This pack arrived without a valid licence')
    const dir = this.dir(packId)
    const paths: Record<string, string> = {}
    for (const [id, asset] of Object.entries(pack.assets)) {
      if (!asset.data || !/^a\d{1,5}$/.test(id) || !ALLOWED.test(asset.name)) continue
      fs.writeFileSync(path.join(dir, `${id}.bin`), this.encrypt(Buffer.from(asset.data, 'base64'), `${packId}/${id}`))
      paths[id] = vaultPath(packId, id, asset.name)
    }
    return paths
  }

  /** Opens one file from the vault, for the account and device it is licensed to. */
  read(file: string): Buffer {
    const parsed = parseVaultPath(file)
    if (!parsed) throw new Error('Not a vault file')
    const blocked = this.blocked(parsed.pack)
    if (blocked) throw new Error(blocked)
    return this.decrypt(fs.readFileSync(path.join(this.dir(parsed.pack), `${parsed.asset}.bin`)), `${parsed.pack}/${parsed.asset}`)
  }

  /** Every pack with files here, licensed or not. */
  packs(): string[] {
    try {
      return fs.readdirSync(this.root).filter((name) => /^[0-9a-f-]{36}$/.test(name))
    } catch {
      return []
    }
  }
}
