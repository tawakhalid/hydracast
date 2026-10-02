import { randomUUID } from 'crypto'
import { EventEmitter } from 'events'
import fs from 'fs'
import path from 'path'
import type { AccountState, AccountUser, LibraryPack, SyncState } from '@shared/site'

/**
 * The Hydracast account this copy of the app is signed in to.
 *
 * Signing in never asks for a password here: the app shows a code, its owner
 * confirms it on the site in a browser where they are already signed in, and
 * the site hands the app a token of its own. That token is kept sealed by
 * Windows to this user.
 *
 * The account does two jobs. It is what purchased packs are tied to, and it
 * keeps a copy of the scenes: everything is built and saved on this PC first,
 * then sent to the account, and sent again until it gets there.
 */

/** Seals and unseals text. Electron's safeStorage in the app. */
export interface TextSeal {
  seal(text: string): Buffer
  unseal(sealed: Buffer): string
}

export type Fetch = (url: string, init?: RequestInit) => Promise<Response>

const POLL_MS = 3000
/** A change is sent once things have been still for this long. */
const SAVE_AFTER_MS = 5000
const RETRY_MS = [15_000, 30_000, 60_000, 120_000, 300_000]

export class Account extends EventEmitter {
  private token = ''
  private user: AccountUser | null = null
  private linking: { code: string; verifyUrl: string } | null = null
  private poll: NodeJS.Timeout | null = null
  private sync: SyncState = 'off'
  private syncedAt: number | null = null
  private error = ''
  private pending: string | null = null
  private saveTimer: NodeJS.Timeout | null = null
  private failures = 0
  private saving = false
  readonly deviceId: string

  constructor(
    private dir: string,
    private seal: TextSeal,
    readonly siteUrl: string,
    private fetcher: Fetch = fetch,
    private timing = { poll: POLL_MS, saveAfter: SAVE_AFTER_MS, retry: RETRY_MS }
  ) {
    super()
    fs.mkdirSync(dir, { recursive: true })
    this.deviceId = this.loadDevice()
    try {
      const saved = JSON.parse(this.seal.unseal(fs.readFileSync(path.join(dir, 'account.bin')))) as {
        token: string
        user: AccountUser
      }
      this.token = saved.token
      this.user = saved.user
      this.sync = 'saved'
    } catch {
      /* not signed in */
    }
  }

  /** A name for this copy of the app that stays the same across restarts. */
  private loadDevice(): string {
    const file = path.join(this.dir, 'device.json')
    try {
      const id = (JSON.parse(fs.readFileSync(file, 'utf-8')) as { id?: string }).id
      if (id && /^[\w-]{8,64}$/.test(id)) return id
    } catch {
      /* first run */
    }
    const id = randomUUID()
    fs.writeFileSync(file, JSON.stringify({ id }), 'utf-8')
    return id
  }

  get signedIn(): boolean {
    return !!this.token && !!this.user
  }

  get userId(): string | null {
    return this.user?.id ?? null
  }

  state(): AccountState {
    return {
      user: this.user,
      linking: this.linking,
      sync: this.signedIn ? this.sync : 'off',
      syncedAt: this.syncedAt,
      error: this.error,
      siteUrl: this.siteUrl
    }
  }

  private changed(): void {
    this.emit('change', this.state())
  }

  private remember(): void {
    const file = path.join(this.dir, 'account.bin')
    if (this.signedIn) fs.writeFileSync(file, this.seal.seal(JSON.stringify({ token: this.token, user: this.user })))
    else fs.rmSync(file, { force: true })
  }

  /** A call to the site as this account. A refused token signs the app out. */
  private async call(target: string, init: RequestInit = {}): Promise<Response> {
    const res = await this.fetcher(`${this.siteUrl}${target}`, {
      ...init,
      headers: { ...(init.headers ?? {}), ...(this.token ? { authorization: `Bearer ${this.token}` } : {}) }
    })
    if (res.status === 401 && this.token) {
      this.forget('This PC was signed out of your account. Sign in again.')
    }
    return res
  }

  private forget(why = ''): void {
    this.token = ''
    this.user = null
    this.sync = 'off'
    this.pending = null
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = null
    this.error = why
    this.remember()
    this.changed()
  }

  /* ------------------------------------------------------------ sign-in ---*/

  /** Starts a sign-in and answers with the code to confirm. Emits `signed-in` when done. */
  async startSignIn(deviceName: string): Promise<{ code: string; verifyUrl: string }> {
    this.cancelSignIn()
    this.error = ''
    const res = await this.fetcher(`${this.siteUrl}/api/app/link/start`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId: this.deviceId, deviceName })
    })
    if (!res.ok) throw new Error('The Hydracast site could not be reached')
    const started = (await res.json()) as { code: string; verifyUrl: string; pollToken: string; expiresIn: number }
    this.linking = { code: started.code, verifyUrl: started.verifyUrl }
    const deadline = Date.now() + started.expiresIn * 1000
    const check = async (): Promise<void> => {
      this.poll = null
      if (!this.linking) return
      try {
        const polled = await this.fetcher(`${this.siteUrl}/api/app/link/poll`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ pollToken: started.pollToken })
        })
        if (polled.status === 200) {
          const body = (await polled.json()) as { token: string; user: AccountUser }
          this.linking = null
          this.token = body.token
          this.user = body.user
          this.sync = 'saved'
          this.remember()
          this.changed()
          this.emit('signed-in')
          return
        }
        if (polled.status === 410 || Date.now() > deadline) {
          this.linking = null
          this.error = 'That sign-in ran out of time. Start again.'
          this.changed()
          return
        }
      } catch {
        /* offline for a moment; keep waiting */
      }
      this.poll = setTimeout(() => void check(), this.timing.poll)
    }
    this.poll = setTimeout(() => void check(), this.timing.poll)
    this.changed()
    return this.linking
  }

  cancelSignIn(): void {
    if (this.poll) clearTimeout(this.poll)
    this.poll = null
    if (this.linking) {
      this.linking = null
      this.changed()
    }
  }

  async signOut(): Promise<void> {
    if (this.token) await this.call('/api/app/signout', { method: 'POST' }).catch(() => undefined)
    this.forget()
  }

  /* ------------------------------------------------------------ library ---*/

  async library(): Promise<LibraryPack[]> {
    if (!this.signedIn) return []
    const res = await this.call('/api/app/library')
    if (!res.ok) throw new Error('Your library could not be loaded')
    return ((await res.json()) as { packs: LibraryPack[] }).packs
  }

  /** Fetches a pack the account owns, with the licence it comes under. */
  async fetchPack(id: string): Promise<{ text: string; licence: string; signature: string }> {
    const res = await this.call(`/api/app/packs/${id}`)
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string }
      throw new Error(body.error || 'This pack could not be fetched')
    }
    const licence = Buffer.from(res.headers.get('x-hydracast-licence') ?? '', 'base64').toString('utf-8')
    return { text: await res.text(), licence, signature: res.headers.get('x-hydracast-signature') ?? '' }
  }

  /** Fresh licences for packs kept on this PC, and which of them are no longer owned. */
  async renewLicences(
    packs: string[]
  ): Promise<{ licences: Record<string, { licence: string; signature: string }>; revoked: string[] } | null> {
    if (!this.signedIn || !packs.length) return null
    try {
      const res = await this.call('/api/app/licences', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ packs })
      })
      return res.ok ? ((await res.json()) as { licences: Record<string, { licence: string; signature: string }>; revoked: string[] }) : null
    } catch {
      return null
    }
  }

  /* --------------------------------------------------------------- sync ---*/

  /** The scenes last saved to the account, or null when there are none. */
  async pullStudio(): Promise<{ studio: unknown; device: string } | null> {
    if (!this.signedIn) return null
    const res = await this.call('/api/app/studio')
    if (!res.ok) return null
    return { studio: await res.json(), device: res.headers.get('x-hydracast-device') ?? '' }
  }

  /**
   * Hands over the scenes as they now are. Only the latest is ever sent: a
   * save that is still waiting is replaced, not queued behind.
   */
  queueStudio(studio: unknown): void {
    if (!this.signedIn) return
    this.pending = JSON.stringify(studio)
    if (this.saving) return
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = setTimeout(() => void this.push(), this.timing.saveAfter)
    if (this.sync === 'saved') {
      this.sync = 'saving'
      this.changed()
    }
  }

  private async push(): Promise<void> {
    this.saveTimer = null
    const body = this.pending
    if (body === null || !this.signedIn || this.saving) return
    this.saving = true
    this.sync = this.failures ? 'retrying' : 'saving'
    this.changed()
    let ok = false
    let detail = ''
    try {
      const res = await this.call('/api/app/studio', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body
      })
      ok = res.ok
      if (!ok) detail = ((await res.json().catch(() => ({}))) as { error?: string }).error ?? `The site replied ${res.status}`
    } catch (err) {
      detail = (err as Error).message || 'The site could not be reached'
    }
    this.saving = false
    if (!this.signedIn) return

    if (ok) {
      this.failures = 0
      this.syncedAt = Date.now()
      this.error = ''
      // Something newer may have arrived while this was on its way.
      if (this.pending === body) {
        this.pending = null
        this.sync = 'saved'
      } else {
        this.saveTimer = setTimeout(() => void this.push(), this.timing.saveAfter)
        this.sync = 'saving'
      }
    } else {
      // Failing is fine: the scenes are safe on this PC. Try again, less often each time.
      const wait = this.timing.retry[Math.min(this.failures, this.timing.retry.length - 1)]
      this.failures += 1
      this.sync = 'retrying'
      this.error = `Scenes not backed up yet (${detail}) - trying again`
      this.saveTimer = setTimeout(() => void this.push(), wait)
    }
    this.changed()
  }

  dispose(): void {
    this.cancelSignIn()
    if (this.saveTimer) clearTimeout(this.saveTimer)
    this.saveTimer = null
  }
}
