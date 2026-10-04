import { ChildProcessWithoutNullStreams, spawn } from 'child_process'
import type { CategoryOption } from '@shared/types'
import type { ForegroundApp, GameSuggestion } from '@shared/gamematch'
import { gameQueries, matchCategory, normalizeGameName } from '@shared/gamematch'

/**
 * Prints the window in front whenever it changes: its handle, the program's
 * path, the product name and description from its version info, and the
 * window title, tab-separated. Hydracast itself is reported as an empty line.
 *
 * PowerShell for the same reason as fullscreen detection: it is a handful of
 * user32 calls, and not worth a compiled addon.
 */
const SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
public static class HydraFront {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr h, uint flags, StringBuilder name, ref uint size);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);

  static Dictionary<string, string> names = new Dictionary<string, string>();

  static string Clean(string s) {
    return (s ?? "").Replace("\\t", " ").Replace("\\r", " ").Replace("\\n", " ").Trim();
  }

  static string NamesOf(string exe) {
    string known;
    if (names.TryGetValue(exe, out known)) return known;
    string found = "\\t";
    try {
      FileVersionInfo v = FileVersionInfo.GetVersionInfo(exe);
      found = Clean(v.ProductName) + "\\t" + Clean(v.FileDescription);
    } catch { }
    names[exe] = found;
    return found;
  }

  public static string Probe(uint self) {
    IntPtr h = GetForegroundWindow();
    if (h == IntPtr.Zero) return "";
    uint pid; GetWindowThreadProcessId(h, out pid);
    if (pid == 0 || pid == self) return "";
    StringBuilder title = new StringBuilder(256);
    GetWindowText(h, title, 256);
    string exe = "";
    // The limited right is granted even for a game running elevated or
    // behind anti-cheat, where opening the process any other way is refused.
    IntPtr p = OpenProcess(0x1000, false, pid);
    if (p != IntPtr.Zero) {
      StringBuilder name = new StringBuilder(1024);
      uint size = 1024;
      if (QueryFullProcessImageName(p, 0, name, ref size)) exe = name.ToString();
      CloseHandle(p);
    }
    return h.ToInt64().ToString() + "\\t" + Clean(exe) + "\\t" + (exe.Length > 0 ? NamesOf(exe) : "\\t") + "\\t" + Clean(title.ToString());
  }
}
"@
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$last = $null
while ($true) {
  $now = [HydraFront]::Probe(__SELF__)
  if ($now -ne $last) {
    $last = $now
    [Console]::Out.WriteLine($now)
    [Console]::Out.Flush()
  }
  Start-Sleep -Milliseconds 2000
}
`

type Log = (level: 'info' | 'warn' | 'error', message: string) => void

/** Follows which window is in front. Calls back on every change. */
class ForegroundWatcher {
  private proc: ChildProcessWithoutNullStreams | null = null
  /** Set once the helper has failed, so it is reported once and not retried forever. */
  private broken = false

  constructor(
    private onChange: (app: ForegroundApp | null) => void,
    private log: Log
  ) {}

  get running(): boolean {
    return this.proc !== null
  }

  start(): void {
    if (this.proc || this.broken || process.platform !== 'win32') return
    let stderr = ''
    let buffer = ''
    // An encoded command, not a pipe: see FullscreenWatcher.
    const script = SCRIPT.replace('__SELF__', String(process.pid))
    const proc = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-EncodedCommand',
        Buffer.from(script, 'utf16le').toString('base64')
      ],
      { windowsHide: true }
    )
    this.proc = proc

    proc.stdout.setEncoding('utf-8')
    proc.stdout.on('data', (chunk: string) => {
      buffer += chunk
      const lines = buffer.split(/\r?\n/)
      buffer = lines.pop() ?? ''
      for (const line of lines) {
        const [hwnd, exe, product, description, title] = line.split('\t')
        this.onChange(
          line.trim()
            ? { hwnd: Number(hwnd) || 0, exe: exe ?? '', product: product ?? '', description: description ?? '', title: title ?? '' }
            : null
        )
      }
    })
    proc.stderr.setEncoding('utf-8')
    proc.stderr.on('data', (chunk: string) => (stderr += chunk))
    proc.stdin.on('error', () => undefined)

    const failed = (detail: string): void => {
      if (this.proc !== proc) return
      this.proc = null
      this.broken = true
      this.log('warn', `Game detection is unavailable (${detail})`)
    }
    proc.on('error', (err) => failed(err.message))
    proc.on('close', (code) => failed(stderr.trim().split(/\r?\n/)[0] || `powershell exited ${code}`))
    proc.stdin.end()
  }

  stop(): void {
    const proc = this.proc
    this.proc = null
    proc?.kill()
  }
}

/** What the detector needs from the rest of the app, kept narrow so it can be tested. */
export interface GameDetectorHost {
  /** False when the popup is switched off or no destination could be updated. */
  enabled(): boolean
  /**
   * Whether to recognise games at all - which a game capture needs even with
   * the popup switched off. Left out, it follows `enabled`.
   */
  watching?(): boolean
  /** Names of the destinations a game would be pushed to. */
  destinations(): string[]
  /** Searches the categories of the destination used as the reference. */
  search(query: string): Promise<CategoryOption[]>
  /** The game the reference destination is set to right now, if it can be read. */
  currentGame(): Promise<string | null>
  suggest(suggestion: GameSuggestion): void
  log: Log
}

/** A game has to hold the foreground this long before it is worth a popup. */
const SETTLE_MS = 8000
/** And this long before a game capture moves to it - long enough to ignore a window flicked past. */
const LOCK_MS = 1500

/** The window of the game being played, for a game capture to hold on to. */
export interface GameWindow {
  hwnd: number
  title: string
  /** The category it was recognised as. */
  game: string
}

/**
 * Notices when a game comes to the front and offers to set it as the category
 * on every destination.
 *
 * It only ever offers. Changing what a channel is listed under is the
 * streamer's call - a launcher, a benchmark or a second game opened for a
 * minute would each rewrite it otherwise.
 *
 * It also remembers which window that game is. A game capture locks on to it
 * and stays there while the streamer reads chat or changes a setting, and
 * moves only when a different recognised game comes to the front.
 */
export class GameDetector {
  private watcher: ForegroundWatcher
  private settle: NodeJS.Timeout | null = null
  private lockTimer: NodeJS.Timeout | null = null
  private locked: GameWindow | null = null
  /** Program -> the category it turned out to be, or null for "not a game". */
  private known = new Map<string, string | null>()
  /** Normalised names not to offer again: turned down, or already what is set. */
  private declined = new Set<string>()
  private current = ''
  private offered = ''
  private sequence = 0

  constructor(private host: GameDetectorHost) {
    this.watcher = new ForegroundWatcher((app) => this.onForeground(app), host.log)
  }

  /** Starts or stops watching to match the setting and the connected accounts. */
  sync(): void {
    if (this.watching()) this.watcher.start()
    else if (this.watcher.running) {
      this.watcher.stop()
      this.clearTimers()
    }
  }

  private watching(): boolean {
    return this.host.watching ? this.host.watching() : this.host.enabled()
  }

  private clearTimers(): void {
    if (this.settle) clearTimeout(this.settle)
    if (this.lockTimer) clearTimeout(this.lockTimer)
    this.settle = null
    this.lockTimer = null
  }

  /** The window of the last game recognised, until it is reported closed. */
  gameWindow(): GameWindow | null {
    return this.locked
  }

  /** That window has closed: there is no game to hold on to until the next one. */
  forget(hwnd: number): void {
    if (this.locked?.hwnd === hwnd) this.locked = null
  }

  /** The streamer set this game themselves, here or through the popup. */
  noteGame(game: string): void {
    this.current = normalizeGameName(game)
    if (this.offered === this.current) this.offered = ''
  }

  /** "Not now": this game is not offered again until Hydracast restarts. */
  decline(game: string): void {
    this.declined.add(normalizeGameName(game))
    if (this.offered === normalizeGameName(game)) this.offered = ''
  }

  private onForeground(app: ForegroundApp | null): void {
    // Hydracast coming to the front says nothing about what is being played.
    if (!app) return
    this.clearTimers()
    const queries = gameQueries(app)
    if (!queries.length) return
    this.lockTimer = setTimeout(() => {
      this.lockTimer = null
      void this.recognise(app, queries).catch(() => undefined)
    }, LOCK_MS)
    this.settle = setTimeout(() => {
      this.settle = null
      void this.consider(app, queries).catch((err: Error) =>
        this.host.log('warn', `Game detection: ${err.message}`)
      )
    }, SETTLE_MS)
  }

  /** Which category this program is, if it is a game - and if so, its window is the one to hold. */
  private async recognise(app: ForegroundApp, queries: string[]): Promise<string | null> {
    if (!this.watching()) return null
    const key = `${app.exe}|${queries[0]}`.toLowerCase()

    let game = this.known.get(key)
    if (game === undefined) {
      let best: { name: string; strength: number } | null = null
      for (const query of queries) {
        const match = matchCategory(query, await this.host.search(query))
        if (match && match.strength > (best?.strength ?? 0)) {
          best = { name: match.option.name, strength: match.strength }
        }
        if (best?.strength === Infinity) break
      }
      game = best?.name ?? null
      this.known.set(key, game)
      if (game) this.host.log('info', `Detected ${game} (${app.title || queries[0]})`)
    }
    if (game && app.hwnd && this.locked?.hwnd !== app.hwnd) {
      this.locked = { hwnd: app.hwnd, title: app.title || game, game }
    }
    return game
  }

  private async consider(app: ForegroundApp, queries: string[]): Promise<void> {
    const mine = ++this.sequence
    const game = await this.recognise(app, queries)
    if (!game || mine !== this.sequence || !this.host.enabled()) return

    const name = normalizeGameName(game)
    if (name === this.current || name === this.offered || this.declined.has(name)) return
    // Read once per game rather than trusted from memory: the category may
    // have been set on the platform's own dashboard.
    const set = await this.host.currentGame().catch(() => null)
    if (mine !== this.sequence) return
    if (set && normalizeGameName(set) === name) {
      this.current = name
      return
    }
    this.offered = name
    this.host.suggest({ game, window: app.title || queries[0], destinations: this.host.destinations() })
  }

  stop(): void {
    this.clearTimers()
    this.watcher.stop()
  }
}
