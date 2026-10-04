/**
 * Keeps the app up to date from the site.
 *
 * A release is three files in the site's storage, under /updates: the
 * installer, its block map, and `latest.yml`, which names the version and the
 * installer's SHA-512. The installed app checks that file shortly after it
 * starts and every few hours, fetches a newer installer in the background and
 * checks it against the hash, then installs it when the app is closed.
 *
 * It never restarts the app by itself: an update that ended a broadcast would
 * be worse than the bug it fixed. "Restart and update" is the streamer's call.
 *
 * The portable build is a single file the app cannot replace while running,
 * so there it only reports that a newer version exists.
 */
import { app, net } from 'electron'
import { autoUpdater } from 'electron-updater'
import type { UpdateState } from '@shared/update'
import { newer, versionOf } from '@shared/update'

const FIRST_CHECK_MS = 15_000
const CHECK_EVERY_MS = 4 * 60 * 60 * 1000

export interface UpdaterOptions {
  /** The folder on the site that holds `latest.yml`, without a trailing slash. */
  feed: string
  log: (level: 'info' | 'warn' | 'success', message: string) => void
  changed: (state: UpdateState) => void
  /** Whether this copy can install an update itself. Defaults to "installed, not portable". */
  canInstall?: boolean
  /** Check straight away rather than after the app has settled. */
  now?: boolean
}

let state: UpdateState = { phase: 'idle', current: app.getVersion() }
let options: UpdaterOptions | null = null
let selfInstalling = false
let timer: NodeJS.Timeout | null = null

function set(patch: Partial<UpdateState>): void {
  state = { ...state, ...patch }
  options?.changed(state)
}

export const updateState = (): UpdateState => state

/** The portable build's check: is the version the site announces newer than this one? */
async function checkByHand(feed: string): Promise<void> {
  const res = await net.fetch(`${feed}/latest.yml`, { cache: 'no-store' })
  if (!res.ok) throw new Error(`the site answered ${res.status}`)
  const version = versionOf(await res.text())
  if (!version) throw new Error('the site did not name a version')
  if (newer(version, state.current)) {
    if (state.version !== version) options?.log('info', `Version ${version} is out`)
    set({ phase: 'available', version, detail: undefined })
  } else set({ phase: 'idle', version: undefined, detail: undefined })
}

/** Asks the site whether there is a newer version. Safe to call at any time. */
export async function checkForUpdate(): Promise<UpdateState> {
  if (!options || state.phase === 'checking' || state.phase === 'downloading' || state.phase === 'ready') return state
  const before = state.phase
  set({ phase: 'checking', checkedAt: Date.now() })
  try {
    if (selfInstalling) {
      // A failed download is reported through the 'error' event, not here.
      const found = await autoUpdater.checkForUpdates()
      found?.downloadPromise?.catch(() => undefined)
    }
    else await checkByHand(options.feed)
    // The installer's events move the state on; with nothing newer, it is still "checking".
    if ((state.phase as string) === 'checking') set({ phase: 'idle', detail: undefined })
  } catch (error) {
    // A site that cannot be reached is not worth a warning every few hours.
    const detail = (error as Error).message.split('\n')[0].slice(0, 200)
    if (before !== 'error') options.log('warn', `Could not check for updates: ${detail}`)
    set({ phase: 'error', detail })
  }
  return state
}

/** Closes the app and installs the update that is waiting. Returns false when none is. */
export function installUpdate(): boolean {
  if (!selfInstalling || state.phase !== 'ready') return false
  // Silent, and back open afterwards.
  setImmediate(() => autoUpdater.quitAndInstall(true, true))
  return true
}

export function initUpdater(opts: UpdaterOptions): void {
  options = opts
  selfInstalling = opts.canInstall ?? (app.isPackaged && !process.env.PORTABLE_EXECUTABLE_FILE)

  if (selfInstalling) {
    autoUpdater.logger = null
    autoUpdater.autoDownload = true
    autoUpdater.autoInstallOnAppQuit = true
    autoUpdater.allowDowngrade = false
    // The whole installer each time: the site hands out files whole, not in the pieces a partial update asks for.
    autoUpdater.disableDifferentialDownload = true
    autoUpdater.setFeedURL({ provider: 'generic', url: opts.feed })
    autoUpdater.on('update-available', (info) => {
      opts.log('info', `Version ${info.version} is out - fetching it in the background`)
      set({ phase: 'downloading', version: info.version, percent: 0, detail: undefined })
    })
    autoUpdater.on('download-progress', (progress) => set({ phase: 'downloading', percent: Math.round(progress.percent) }))
    autoUpdater.on('update-downloaded', (info) => {
      opts.log('success', `Version ${info.version} is ready - it installs when Hydracast is closed`)
      set({ phase: 'ready', version: info.version, percent: 100 })
    })
    autoUpdater.on('error', (error) => {
      const detail = (error?.message ?? 'unknown error').split('\n')[0].slice(0, 200)
      if (state.phase === 'downloading') opts.log('warn', `The update could not be fetched: ${detail}`)
      set({ phase: 'error', detail })
    })
  } else if (!app.isPackaged && opts.canInstall === undefined) {
    // Run from source: there is nothing to update.
    return
  }

  setTimeout(() => void checkForUpdate(), opts.now ? 0 : FIRST_CHECK_MS)
  timer = setInterval(() => void checkForUpdate(), CHECK_EVERY_MS)
  timer.unref?.()
}

export function stopUpdater(): void {
  if (timer) clearInterval(timer)
  timer = null
}
