import { ChildProcessWithoutNullStreams, spawn } from 'child_process'
import { EventEmitter } from 'events'

/** A window that currently covers a whole monitor. */
export interface FullscreenWindow {
  /** The window handle, which is also the number in Chromium's capture id. */
  hwnd: number
  title: string
}

/** The helper is shut down once nothing has asked for this long. */
const IDLE_MS = 15000

/**
 * Prints, once a second, the window that covers an entire monitor - or an
 * empty line when there is none.
 *
 * Chromium can capture a window but cannot say which one is a game, and an
 * Electron app has no access to window geometry without a native module. The
 * window list is three user32 calls away, so rather than ship a compiled addon
 * for it this asks PowerShell, which every Windows install already has.
 *
 * "Covers a monitor" is the test because it is what both exclusive and
 * borderless fullscreen look like from outside, and it is the same test OBS
 * applies. A maximised window with a title bar reaches every edge too, so it
 * is ruled out - otherwise a browser brought to the front would pass for the
 * game. The foreground window wins when two monitors each hold one.
 */
const SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class HydraWin {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] public struct MONITORINFO { public int cb; public RECT m; public RECT w; public uint f; }
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr h, uint f);
  [DllImport("user32.dll")] static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFO i);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int a, out int v, int s);

  public static void Init() { SetProcessDPIAware(); }

  static bool Covers(IntPtr h, uint self) {
    if (!IsWindowVisible(h) || IsIconic(h)) return false;
    if (IsZoomed(h) && (GetWindowLong(h, -16) & 0x00C00000) == 0x00C00000) return false;
    uint pid; GetWindowThreadProcessId(h, out pid);
    if (pid == self) return false;
    int cloaked = 0;
    DwmGetWindowAttribute(h, 14, out cloaked, 4);
    if (cloaked != 0) return false;
    StringBuilder cls = new StringBuilder(128);
    GetClassName(h, cls, 128);
    string c = cls.ToString();
    if (c == "Progman" || c == "WorkerW" || c == "Shell_TrayWnd" || c == "Windows.UI.Core.CoreWindow") return false;
    RECT r; if (!GetWindowRect(h, out r)) return false;
    MONITORINFO mi = new MONITORINFO(); mi.cb = Marshal.SizeOf(typeof(MONITORINFO));
    if (!GetMonitorInfo(MonitorFromWindow(h, 2), ref mi)) return false;
    return r.L <= mi.m.L && r.T <= mi.m.T && r.R >= mi.m.R && r.B >= mi.m.B;
  }

  static string Describe(IntPtr h) {
    StringBuilder t = new StringBuilder(256);
    GetWindowText(h, t, 256);
    string title = t.ToString().Replace("\\t", " ").Replace("\\r", " ").Replace("\\n", " ");
    if (title.Length == 0) return "";
    return h.ToInt64().ToString() + "\\t" + title;
  }

  public static string Probe(uint self) {
    IntPtr fg = GetForegroundWindow();
    if (fg != IntPtr.Zero && Covers(fg, self)) { string d = Describe(fg); if (d.Length > 0) return d; }
    string found = "";
    EnumWindows(delegate(IntPtr h, IntPtr l) {
      if (Covers(h, self)) { string d = Describe(h); if (d.Length > 0) { found = d; return false; } }
      return true;
    }, IntPtr.Zero);
    return found;
  }
}
"@
[HydraWin]::Init()
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
while ($true) {
  [Console]::Out.WriteLine([HydraWin]::Probe(__SELF__))
  [Console]::Out.Flush()
  Start-Sleep -Milliseconds 1000
}
`

/**
 * Answers "is a game running fullscreen, and which window is it".
 *
 * The helper process starts on the first question and stops by itself once the
 * questions stop, so a studio with no game capture source never pays for it.
 * Emits `log(level, message)`.
 */
export class FullscreenWatcher extends EventEmitter {
  private proc: ChildProcessWithoutNullStreams | null = null
  private latest: FullscreenWindow | null = null
  private idle: NodeJS.Timeout | null = null
  /** Set once the helper has failed, so it is reported once and not retried forever. */
  private broken = false

  /** The current fullscreen window, as of the last second. */
  current(): FullscreenWindow | null {
    if (process.platform !== 'win32' || this.broken) return null
    this.touch()
    if (!this.proc) this.start()
    return this.latest
  }

  private touch(): void {
    if (this.idle) clearTimeout(this.idle)
    this.idle = setTimeout(() => this.stop(), IDLE_MS)
  }

  private start(): void {
    let stderr = ''
    let buffer = ''
    // Passed as an encoded command rather than piped in: PowerShell reads a
    // piped script a line at a time and gives up on the first multi-line block.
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
      // Only the newest line matters; anything older is already stale.
      const line = lines[lines.length - 1]
      if (line === undefined) return
      const tab = line.indexOf('\t')
      const hwnd = tab > 0 ? Number(line.slice(0, tab)) : NaN
      this.latest = Number.isFinite(hwnd) && hwnd > 0 ? { hwnd, title: line.slice(tab + 1) } : null
    })
    proc.stderr.setEncoding('utf-8')
    proc.stderr.on('data', (chunk: string) => (stderr += chunk))
    proc.stdin.on('error', () => undefined)

    const failed = (detail: string): void => {
      if (this.proc !== proc) return
      this.proc = null
      this.latest = null
      this.broken = true
      this.emit(
        'log',
        'warn',
        `Fullscreen game detection is unavailable (${detail}) - use "Capture specific window" instead`
      )
    }
    proc.on('error', (err) => failed(err.message))
    proc.on('close', (code) => {
      if (this.proc !== proc) return
      failed(stderr.trim().split(/\r?\n/)[0] || `powershell exited ${code}`)
    })

    proc.stdin.end()
  }

  stop(): void {
    if (this.idle) clearTimeout(this.idle)
    this.idle = null
    const proc = this.proc
    this.proc = null
    this.latest = null
    proc?.kill()
  }
}
