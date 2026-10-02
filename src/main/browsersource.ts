import { BrowserWindow, session } from 'electron'
import type { BrowserFrame, BrowserInput, BrowserSourceOptions } from '@shared/studio'

const PARTITION = 'browser-source'

/**
 * Renders web pages off screen for browser sources.
 *
 * Each page is a windowless, transparent Chromium view that reports what it
 * painted; those pixels are forwarded to the compositor, which draws them like
 * any other source. Pages run sandboxed in a session of their own with no
 * preload, so an overlay URL gets a browser tab's privileges and nothing of
 * Hydracast's.
 */
export class BrowserSources {
  private pages = new Map<string, BrowserWindow>()

  constructor(
    private readonly deliver: (frame: BrowserFrame) => void,
    private readonly log: (level: 'info' | 'warn', message: string) => void
  ) {}

  open(key: string, options: BrowserSourceOptions): void {
    const open = this.pages.get(key)
    if (open) {
      // Asked for again by a window that has just reloaded: it has none of the
      // page's pixels, and a page that is not changing would never send any.
      if (!open.isDestroyed()) open.webContents.invalidate()
      return
    }
    const width = Math.round(options.width)
    const height = Math.round(options.height)

    const page = new BrowserWindow({
      width,
      height,
      show: false,
      frame: false,
      transparent: true,
      skipTaskbar: true,
      webPreferences: {
        offscreen: true,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
        session: session.fromPartition(PARTITION)
      }
    })
    this.pages.set(key, page)

    const contents = page.webContents
    contents.setFrameRate(Math.min(60, Math.max(1, Math.round(options.fps))))
    contents.setAudioMuted(options.muted)
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    contents.on('dom-ready', () => {
      if (options.css.trim()) void contents.insertCSS(options.css).catch(() => undefined)
    })
    contents.on('did-fail-load', (_e, code, description, _url, isMainFrame) => {
      // -3 is an aborted load, which a redirecting overlay does on purpose.
      if (isMainFrame && code !== -3) {
        this.log('warn', `Browser source could not load ${options.url}: ${description}`)
      }
    })

    contents.on('paint', (_event, dirty, image) => {
      const size = image.getSize()
      if (!size.width || !size.height) return
      const full = image.toBitmap()
      // On a scaled display the bitmap is larger than the size it reports.
      // Work in the bitmap's own pixels so the compositor never has to care.
      const ratio = Math.sqrt(full.length / 4 / (size.width * size.height))
      const pixelWidth = Math.round(size.width * ratio)
      const pixelHeight = Math.round(size.height * ratio)

      const partial =
        Math.abs(ratio - 1) < 0.001 &&
        (dirty.width < size.width || dirty.height < size.height) &&
        dirty.width > 0 &&
        dirty.height > 0
      if (partial) {
        // Most overlays repaint a small corner; sending only that keeps a
        // ticking counter from costing a full frame thirty times a second.
        this.deliver({
          key,
          width: pixelWidth,
          height: pixelHeight,
          x: dirty.x,
          y: dirty.y,
          w: dirty.width,
          h: dirty.height,
          data: image.crop(dirty).toBitmap()
        })
        return
      }
      this.deliver({
        key,
        width: pixelWidth,
        height: pixelHeight,
        x: 0,
        y: 0,
        w: pixelWidth,
        h: pixelHeight,
        data: full
      })
    })

    void contents.loadURL(options.url).catch(() => undefined)
  }

  setMuted(key: string, muted: boolean): void {
    this.pages.get(key)?.webContents.setAudioMuted(muted)
  }

  /**
   * Passes a click, a scroll or a key press on to a page, for interacting with
   * one that needs it - logging in to an overlay, pressing play. Only the
   * fields an input event has are read; nothing else reaches the page.
   */
  input(key: string, event: BrowserInput): void {
    const contents = this.pages.get(key)?.webContents
    if (!contents || contents.isDestroyed()) return
    const modifiers = (Array.isArray(event.modifiers) ? event.modifiers : []).filter((m) =>
      ['shift', 'control', 'alt', 'meta'].includes(m)
    ) as ('shift' | 'control' | 'alt' | 'meta')[]
    const n = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : 0)
    switch (event.type) {
      case 'mouseDown':
      case 'mouseUp':
      case 'mouseMove':
        contents.sendInputEvent({
          type: event.type,
          x: n(event.x),
          y: n(event.y),
          button: event.button === 'right' ? 'right' : event.button === 'middle' ? 'middle' : 'left',
          clickCount: Math.min(3, Math.max(0, n(event.clickCount))),
          modifiers
        })
        break
      case 'mouseWheel':
        contents.sendInputEvent({
          type: 'mouseWheel',
          x: n(event.x),
          y: n(event.y),
          deltaX: n(event.deltaX),
          deltaY: n(event.deltaY),
          modifiers
        })
        break
      case 'keyDown':
      case 'keyUp':
      case 'char':
        if (typeof event.keyCode !== 'string' || !event.keyCode || event.keyCode.length > 24) return
        contents.sendInputEvent({ type: event.type, keyCode: event.keyCode, modifiers })
        break
    }
  }

  reload(key: string): void {
    this.pages.get(key)?.webContents.reloadIgnoringCache()
  }

  close(key: string): void {
    const page = this.pages.get(key)
    if (!page) return
    this.pages.delete(key)
    if (!page.isDestroyed()) page.destroy()
  }

  dispose(): void {
    for (const key of [...this.pages.keys()]) this.close(key)
  }
}

/** Refuses camera, microphone, location and the like to every overlay page. */
export function lockDownBrowserSources(): void {
  const partition = session.fromPartition(PARTITION)
  partition.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
  partition.setPermissionCheckHandler(() => false)
}
