/**
 * Updates: what the app knows about a newer version of itself.
 *
 * The installed app fetches a new version from the site in the background and
 * installs it when it is next closed - never while it is open, because that
 * would end a broadcast. The portable build cannot replace itself, so it only
 * says a newer one is out and where to get it.
 */

export type UpdatePhase =
  /** Nothing newer is known of. */
  | 'idle'
  | 'checking'
  /** A newer version is being fetched. */
  | 'downloading'
  /** Fetched; it goes in when the app is closed, or now if asked. */
  | 'ready'
  /** Newer, but this copy cannot install it itself. */
  | 'available'
  | 'error'

export interface UpdateState {
  phase: UpdatePhase
  /** The version running. */
  current: string
  /** The newer version, once one is known. */
  version?: string
  /** How much of it has arrived, 0-100. */
  percent?: number
  /** Why the last check failed. */
  detail?: string
  /** When the site was last asked. */
  checkedAt?: number
}

const parts = (version: string): number[] =>
  version
    .trim()
    .replace(/^v/i, '')
    .split(/[.+-]/)
    .slice(0, 3)
    .map((n) => Number.parseInt(n, 10) || 0)

/** Whether version `a` is newer than version `b`. */
export function newer(a: string, b: string): boolean {
  const [x, y] = [parts(a), parts(b)]
  for (let i = 0; i < 3; i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0)
  }
  return false
}

/** The version a release's `latest.yml` announces, or null when it is not one. */
export function versionOf(yml: string): string | null {
  const found = /^version:\s*['"]?(\d+\.\d+\.\d+[\w.+-]*)['"]?\s*$/m.exec(yml)
  return found ? found[1] : null
}
