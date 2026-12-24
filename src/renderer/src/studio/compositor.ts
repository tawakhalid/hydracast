import type { ActivityEvent, ChatMessage, PlatformKind } from '@shared/types'
import type {
  AlertRun,
  AnimationFrame,
  AudioChannel,
  AudioDevice,
  AudioFx,
  Box,
  Scene,
  SceneSource,
  SceneTransition,
  StudioConfig
} from '@shared/studio'
import {
  activeScene,
  gameWindowId,
  ALERT_KINDS,
  alertFor,
  alertTiming,
  animationFrame,
  canCrop,
  channelsOnAir,
  containRect,
  contentRect,
  croppedRect,
  formatAlert,
  editedStudio,
  matchCapture,
  MAX_DELAY_MS,
  paintedSources,
  resourceKey,
  sourcesInUse
} from '@shared/studio'
import { cssFilter, filterOf, maskRadius, scrollOffset } from '@shared/filters'
import { pickGameTarget } from '@shared/gamematch'
import type { PreviewQuality } from '@shared/types'

/** How often the preview is refreshed at low quality. */
export const PREVIEW_LOW_FPS = 12
import { AUDIO_WORKLETS } from './worklets'
import { Keyer } from './keyer'

export type SourceStatus = 'ok' | 'loading' | 'missing' | 'error'

export interface SourceInfo {
  status: SourceStatus
  /** Why a source is not showing, in words fit for a tooltip. */
  detail?: string
}

/** The live data the widgets draw from. */
export interface StudioFeedData {
  messages: ChatMessage[]
  activity: ActivityEvent[]
  /** Summed viewers, or -1 when no destination reports one. */
  viewers: number
  sessionStartedAt: number | null
  /** The name each destination was given, by id, for alerts that say where they came from. */
  destinations?: Record<string, string>
}

/** Whatever a source needs opened: a capture, a device, a file or a page. */
interface Resource {
  key: string
  kind: SceneSource['kind']
  status: SourceStatus
  detail?: string
  media: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement | null
  stream: MediaStream | null
  width: number
  height: number
  retry: ReturnType<typeof setTimeout> | null
  released: boolean
  /** Game capture: the poll that looks for a fullscreen window, and its catch. */
  poll?: ReturnType<typeof setInterval>
  target?: string | null
  busy?: boolean
  /** Slide show. */
  slides?: HTMLImageElement[]
  order?: number[]
  startedAt?: number
  /** Anything that makes sound. */
  node?: AudioNode
  strip?: Strip
  /** False while only the studio-mode draft uses it, which keeps it off the stream. */
  onAir?: boolean
  /** Browser source: the page's pixels as they arrive. */
  surface?: CanvasRenderingContext2D
  /** The source whose playhead a media resource remembers. */
  sourceId?: string
}

/** One device on the mixer, once it has been asked for. */
interface Channel {
  /** Identifies what is connected, so a device change is noticed. */
  key: string
  stream: MediaStream | null
  node: AudioNode | null
  strip: Strip | null
  /** The output device being captured for this channel, once it is. */
  capturing: string | null
  status: SourceStatus
  detail?: string
  retry: ReturnType<typeof setTimeout> | null
}

/** What a strip is told beyond the shaping every strip has. */
type StripSettings = AudioFx &
  Partial<
    Pick<
      AudioChannel,
      'boostDb' | 'gate' | 'gateThreshold' | 'compressor' | 'compressorThreshold' | 'compressorRatio'
    >
  >

/**
 * The run of nodes between something that makes sound and the mix: boost,
 * mono, gate, compressor, delay, fader, balance, and the meter after them all.
 *
 * The gate and compressor are wired in only while they are on. Left in the
 * path "set to do nothing", a compressor still delays the sound by its
 * look-ahead, which is enough to hear against a channel that has none.
 */
class Strip {
  readonly input: GainNode
  readonly analyser: AnalyserNode
  private fold: GainNode
  private gate: AudioWorkletNode | null = null
  private compressor: DynamicsCompressorNode
  private delay: DelayNode
  private fader: GainNode
  private pan: StereoPannerNode
  private wired = ''

  constructor(
    private audio: AudioContext,
    private mix: AudioNode,
    worklets: boolean
  ) {
    this.input = audio.createGain()
    this.fold = audio.createGain()
    this.fold.channelCountMode = 'explicit'
    this.fold.channelInterpretation = 'speakers'
    if (worklets) {
      try {
        this.gate = new AudioWorkletNode(audio, 'hydra-gate', { outputChannelCount: [2] })
      } catch {
        this.gate = null
      }
    }
    this.compressor = audio.createDynamicsCompressor()
    this.delay = audio.createDelay(MAX_DELAY_MS / 1000 + 0.1)
    this.fader = audio.createGain()
    this.pan = audio.createStereoPanner()
    this.analyser = audio.createAnalyser()
    this.analyser.fftSize = 512
  }

  /** `audible` is false for a hidden source, or one that is not on air. */
  apply(fx: StripSettings, audible: boolean): void {
    const now = this.audio.currentTime
    this.input.gain.value = Math.pow(10, (fx.boostDb ?? 0) / 20)
    this.fold.channelCount = fx.mono ? 1 : 2
    this.gate?.parameters.get('threshold')?.setValueAtTime(fx.gateThreshold ?? -45, now)
    this.compressor.threshold.value = fx.compressorThreshold ?? -18
    this.compressor.ratio.value = fx.compressorRatio ?? 4
    this.delay.delayTime.value = Math.min(MAX_DELAY_MS, Math.max(0, fx.delayMs)) / 1000
    // A short ramp: a fader dragged through a loud passage otherwise crackles.
    // A strip being set up starts at its level, or its first moments play at full volume.
    const level = fx.muted || !audible ? 0 : fx.volume
    if (this.wired) this.fader.gain.setTargetAtTime(level, now, 0.015)
    else this.fader.gain.setValueAtTime(level, now)
    this.pan.pan.value = Math.min(1, Math.max(-1, fx.balance))

    const gate = !!fx.gate && !!this.gate
    const wired = `${gate}|${!!fx.compressor}|${fx.monitor}`
    if (wired === this.wired) return
    this.wired = wired
    this.unwire()
    let tail: AudioNode = this.input.connect(this.fold)
    if (gate) tail = tail.connect(this.gate!)
    if (fx.compressor) tail = tail.connect(this.compressor)
    tail.connect(this.delay).connect(this.fader).connect(this.pan)
    this.pan.connect(this.analyser)
    if (fx.monitor !== 'monitor') this.pan.connect(this.mix)
    if (fx.monitor !== 'off') this.pan.connect(this.audio.destination)
  }

  private unwire(): void {
    const nodes = [this.input, this.fold, this.gate, this.compressor, this.delay, this.fader, this.pan]
    for (const node of nodes) node?.disconnect()
  }

  dispose(): void {
    this.unwire()
    this.wired = ''
  }
}

/** One coloured stretch of a widget line. */
interface Run {
  text: string
  color: string
}

/** A scene change in progress: the outgoing picture, frozen, and how it gives way. */
interface Transition {
  settings: SceneTransition
  snapshot: HTMLCanvasElement
  createdAt: number
  /** Null while a stinger's video is still opening. */
  startedAt: number | null
  video: HTMLVideoElement | null
  /** A stinger's sound on its way into the mix. */
  strip: Strip | null
  cleanup: () => void
}

/** A source's blending mode as the canvas names it. */
const BLENDS: Record<string, GlobalCompositeOperation> = {
  add: 'lighter',
  screen: 'screen',
  multiply: 'multiply',
  overlay: 'overlay',
  lighten: 'lighten',
  darken: 'darken',
  difference: 'difference'
}

const VIDEO_FILE = /\.(webm|mp4|m4v|mov|mkv|ogv)$/i

const SLIDES: Record<string, [number, number]> = {
  'slide-left': [-1, 0],
  'slide-right': [1, 0],
  'slide-up': [0, -1],
  'slide-down': [0, 1]
}

/** How often a capture that has gone missing is looked for again. */
const RETRY_MS = 3000
/**
 * How often a program that is not running is looked for again. Each look
 * starts the audio helper afresh, which is not worth doing every few seconds
 * for an app that may not be opened all evening.
 */
const APP_RETRY_MS = 6000
const GAME_POLL_MS = 1500
/** Text is measured at this size and scaled to its box when painted. */
const EM = 100
const LINE = 125

const PLATFORM_COLORS: Record<PlatformKind, string> = {
  twitch: '#a970ff',
  youtube: '#ff4d6a',
  kick: '#53fc18',
  facebook: '#4d94ff',
  trovo: '#21b459',
  tiktok: '#25f4ee',
  custom: '#8b93ad'
}
const PLATFORM_NAMES: Record<PlatformKind, string> = {
  twitch: 'Twitch',
  youtube: 'YouTube',
  kick: 'Kick',
  facebook: 'Facebook',
  trovo: 'Trovo',
  tiktok: 'TikTok',
  custom: 'Custom'
}

/**
 * Recorder formats in order of preference. H.264 first because the GPU can
 * usually produce it for free; the VP codecs are the software fallbacks. All of
 * them arrive in a Matroska container, which is what the encoder reads.
 */
const RECORDER_TYPES = [
  'video/x-matroska;codecs=avc1,opus',
  'video/webm;codecs=h264,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm;codecs=vp9,opus',
  'video/webm'
]

function hexToRgba(hex: string, alpha: number): string {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim())
  if (!m) return `rgba(0, 0, 0, ${alpha})`
  return `rgba(${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)}, ${alpha})`
}

function fmtDuration(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  return [h, m, sec % 60].map((n) => String(n).padStart(2, '0')).join(':')
}

/**
 * Paints the active scene onto a canvas and mixes the audio beside it.
 *
 * It lives outside React on purpose. The canvas is the stream: it has to keep
 * painting while the preview panel is hidden, collapsed or mid-drag, so it
 * cannot belong to a component that may unmount. Components borrow the canvas
 * to display it and hand this class a config to follow.
 *
 * In studio mode there is a second canvas, showing the scenes being arranged.
 * It is never recorded: only `canvas` goes out.
 */
export class Compositor {
  readonly canvas = document.createElement('canvas')
  /** What studio mode is arranging. Painted only while there is a draft. */
  readonly draftCanvas = document.createElement('canvas')
  private liveCtx = this.canvas.getContext('2d', { alpha: false })!
  private draftCtx = this.draftCanvas.getContext('2d', { alpha: false })!
  /** Whichever of the two is being painted. */
  private ctx = this.liveCtx
  private config: StudioConfig | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  private timerFps = 0
  private resources = new Map<string, Resource>()

  private blocks = new Map<string, { width: number; height: number; widths: number[] }>()
  private wraps = new Map<string, Run[][]>()
  /** Contents of the files that text sources read from. */
  private fileTexts = new Map<string, string | null>()
  private fileTimer: ReturnType<typeof setInterval> | null = null
  /** Where each media source had got to when its scene was left. */
  private playheads = new Map<string, number>()

  private feed: StudioFeedData = { messages: [], activity: [], viewers: -1, sessionStartedAt: null }
  /** Events waiting for the alert box, oldest first, and when the head went up. */
  private alerts: ActivityEvent[] = []
  private alertShownAt = 0
  /** The alert boxes that have already begun the alert on show - sound, video. */
  private alertStarted = new Set<string>()
  /** The alert box the last test was asked of. */
  private testBox: string | null = null
  private transition: Transition | null = null
  /** Whether each source was visible last frame and when that changed, per canvas. */
  private shown = new Map<string, { visible: boolean; at: number }>()
  /** The scene each canvas showed last, to notice one going on show. */
  private activeIds: (string | undefined)[] = []
  private viewIndex = 0
  /** One per source with a chroma key, made the first time it is painted. */
  private keyers = new Map<string, Keyer>()
  private seenEvents = new Set<string>()
  private readonly bornAt = Date.now()

  private audio: AudioContext | null = null
  private mix: MediaStreamAudioDestinationNode | null = null
  /** Resolves true once the gate and the PCM player can be created. */
  private worklets: Promise<boolean> | null = null
  private channels = new Map<string, Channel>()
  private outputEvents: (() => void)[] = []
  /** The game window the game audio channels were last opened on. */
  private gameAudioTarget: string | null = null
  private meterBuffer = new Float32Array(512)

  private recorder: MediaRecorder | null = null
  private recorderStream: MediaStream | null = null
  /** Index into RECORDER_TYPES; advanced when a format fails at runtime. */
  private recorderType = 0

  private browserFrames: (() => void) | null = null
  private listeners = new Set<() => void>()
  private version = 0

  constructor() {
    // A crash of the GPU process takes the canvases' contents with it. Chromium
    // brings a 2D context back on its own; this records that it happened, since
    // until it does the stream is black and nothing else says why.
    for (const [name, canvas] of [
      ['live', this.canvas],
      ['draft', this.draftCanvas]
    ] as const) {
      canvas.addEventListener('contextlost', () => {
        window.hydracast?.studioLog?.('warn', `The ${name} canvas lost its drawing context`)
      })
      canvas.addEventListener('contextrestored', () => {
        window.hydracast?.studioLog?.('info', `The ${name} canvas has its drawing context back`)
        this.draw()
      })
    }
  }

  /* ----------------------------------------------------- subscriptions ---*/

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Changes whenever a source or audio channel changes state. */
  getVersion = (): number => this.version

  private notify(): void {
    this.version += 1
    this.followGameAudio()
    for (const listener of this.listeners) listener()
  }

  /* ------------------------------------------------------------ config ---*/

  /** Follows a new config: resizes, re-times and acquires whatever it needs. */
  apply(config: StudioConfig): void {
    const before = this.config
    // Taken before anything is repainted: the transition needs the last frame
    // of the scene being left.
    if (
      before &&
      before.activeSceneId !== config.activeSceneId &&
      config.transition.kind !== 'cut' &&
      this.canvas.width > 0
    ) {
      this.beginTransition(config.transition)
    }
    this.config = config
    this.resize()
    this.noteActiveScenes(config)

    if (!this.timer || this.timerFps !== config.fps) {
      if (this.timer) clearInterval(this.timer)
      this.timerFps = config.fps
      this.timer = setInterval(() => this.draw(), 1000 / config.fps)
    }
    if (!this.fileTimer) this.fileTimer = setInterval(() => this.readTextFiles(), 1000)

    this.reconcile(config)
    this.pruneKeyers(config)
    this.readTextFiles()
    this.syncChannels(channelsOnAir(config))
    this.draw()
  }

  /** Lets go of the keyer of any source that no longer has a chroma key. */
  private pruneKeyers(config: StudioConfig): void {
    if (!this.keyers.size) return
    const keyed = new Set<string>()
    for (const scene of [...config.scenes, ...(config.draft?.scenes ?? [])]) {
      for (const source of scene.sources) {
        if (filterOf(source.filters, 'chroma')) keyed.add(source.id)
      }
    }
    for (const [id, keyer] of this.keyers) {
      if (keyed.has(id)) continue
      keyer.dispose()
      this.keyers.delete(id)
    }
  }

  /** Lets go of every capture and device; used when the studio is switched off. */
  suspend(): void {
    this.stopEncoding()
    this.config = null
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    if (this.fileTimer) clearInterval(this.fileTimer)
    this.fileTimer = null
    for (const key of [...this.resources.keys()]) this.release(key)
    this.endTransition()
    this.activeIds = []
    this.shown.clear()
    for (const keyer of this.keyers.values()) keyer.dispose()
    this.keyers.clear()
    for (const id of [...this.channels.keys()]) this.releaseChannel(id)
    this.notify()
  }

  /** Hands the widgets fresh chat, activity and viewer data. */
  setFeed(feed: StudioFeedData): void {
    for (const event of feed.activity) {
      if (this.seenEvents.has(event.id)) continue
      this.seenEvents.add(event.id)
      // History loaded at start-up is not news; only what arrives live is.
      if (event.timestamp >= this.bornAt - 5000) this.alerts.push(event)
    }
    if (this.alerts.length > 30) this.alerts.splice(0, this.alerts.length - 30)
    this.feed = feed
  }

  /**
   * The canvas cannot change size under a running recorder - the encoder was
   * told the old one - so a resize waits for the broadcast to end.
   */
  private resize(): void {
    const config = this.config
    if (!config) return
    if (this.draftCanvas.width !== config.width) this.draftCanvas.width = config.width
    if (this.draftCanvas.height !== config.height) this.draftCanvas.height = config.height
    if (this.recorder) return
    if (this.canvas.width !== config.width) this.canvas.width = config.width
    if (this.canvas.height !== config.height) this.canvas.height = config.height
  }

  /* ----------------------------------------------------------- sources ---*/

  infoFor(source: SceneSource): SourceInfo {
    if (source.kind === 'scene') {
      const config = this.config
      const exists = !!config && editedStudio(config).scenes.some((s) => s.id === source.sceneId)
      return exists ? { status: 'ok' } : { status: 'missing', detail: 'That scene no longer exists' }
    }
    if (source.kind === 'text' && source.fromFile) {
      const text = this.fileTexts.get(source.path ?? '')
      if (text === undefined) return { status: 'loading' }
      return text === null
        ? { status: 'missing', detail: 'The text file could not be read' }
        : { status: 'ok' }
    }
    const key = resourceKey(source)
    if (!key) {
      if (source.kind === 'image' || source.kind === 'media') {
        return { status: 'missing', detail: 'No file chosen' }
      }
      if (source.kind === 'slideshow') return { status: 'missing', detail: 'No images chosen' }
      if (source.kind === 'browser') return { status: 'missing', detail: 'No URL set' }
      return { status: 'ok' }
    }
    const resource = this.resources.get(key)
    if (!resource) return { status: 'loading' }
    return { status: resource.status, detail: resource.detail }
  }

  /** The size of what a source shows once its crop is taken off, or null when it has none yet. */
  naturalSize(source: SceneSource): { width: number; height: number } | null {
    const full = this.fullSize(source)
    if (!full || !canCrop(source.kind)) return full
    const { width, height } = croppedRect(source, full.width, full.height)
    return { width, height }
  }

  /** The content's own size before any crop, or null when it has none or none yet. */
  fullSize(source: SceneSource): { width: number; height: number } | null {
    if (source.kind === 'text' && !source.fromFile) {
      const block = this.measure(this.textOf(source), source)
      return { width: block.width, height: block.height }
    }
    if (source.kind === 'scene') {
      return this.config ? { width: this.config.width, height: this.config.height } : null
    }
    const key = resourceKey(source)
    const resource = key ? this.resources.get(key) : undefined
    if (!resource || resource.status !== 'ok' || !resource.width || !resource.height) return null
    return { width: resource.width, height: resource.height }
  }

  /** The canvas showing what is being edited: the draft in studio mode, else what is on air. */
  get stageCanvas(): HTMLCanvasElement {
    return this.config?.draft ? this.draftCanvas : this.canvas
  }

  /**
   * The page behind a browser source: the key it is opened under and the
   * canvas its pixels arrive on. Null until the page has been opened.
   */
  page(source: SceneSource): { key: string; canvas: HTMLCanvasElement } | null {
    const key = source.kind === 'browser' ? resourceKey(source) : null
    const resource = key ? this.resources.get(key) : undefined
    return key && resource?.surface ? { key, canvas: resource.surface.canvas } : null
  }

  /** Reloads the page behind a browser source. */
  refresh(source: SceneSource): void {
    const key = resourceKey(source)
    if (key && source.kind === 'browser') window.hydracast.reloadBrowserSource(key)
  }

  /** Every source that has to be open: what is on air, then what the draft adds. */
  private wanted(config: StudioConfig): Map<string, { source: SceneSource; onAir: boolean }> {
    const wanted = new Map<string, { source: SceneSource; onAir: boolean }>()
    const collect = (view: StudioConfig, onAir: boolean): void => {
      for (const source of sourcesInUse(view, activeScene(view))) {
        const key = resourceKey(source)
        if (key && !wanted.has(key)) wanted.set(key, { source, onAir })
        if (source.kind !== 'alert') continue
        // An event with a picture of its own needs that picture open as well.
        for (const kind of ALERT_KINDS) {
          const variant = alertFor(source, kind)
          const own = resourceKey(variant)
          if (own && !wanted.has(own)) wanted.set(own, { source: variant, onAir })
        }
      }
    }
    collect(config, true)
    if (config.draft) collect(editedStudio(config), false)
    return wanted
  }

  private reconcile(config: StudioConfig): void {
    const wanted = this.wanted(config)
    for (const key of [...this.resources.keys()]) {
      if (!wanted.has(key)) this.release(key)
    }
    for (const [key, { source, onAir }] of wanted) {
      const existing = this.resources.get(key)
      if (existing) {
        existing.onAir = onAir
        this.tune(existing, source)
      } else this.acquire(key, source, onAir)
    }
  }

  /** Media files playing in the scene that is on air: the mixer's other strips. */
  mediaOnAir(): SceneSource[] {
    const config = this.config
    if (!config) return []
    const seen = new Set<string>()
    return sourcesInUse(config, activeScene(config)).filter(
      (s) => s.kind === 'media' && !!s.path && (seen.has(s.id) ? false : (seen.add(s.id), true))
    )
  }

  private acquire(key: string, source: SceneSource, onAir: boolean): void {
    const resource: Resource = {
      key,
      kind: source.kind,
      status: 'loading',
      media: null,
      stream: null,
      width: 0,
      height: 0,
      retry: null,
      released: false,
      sourceId: source.id,
      onAir
    }
    this.resources.set(key, resource)
    void this.load(resource, source)
  }

  private async load(resource: Resource, source: SceneSource): Promise<void> {
    try {
      switch (source.kind) {
        case 'image':
          await this.loadImage(resource, source)
          break
        case 'slideshow':
          await this.loadSlides(resource, source)
          break
        case 'media':
          await this.loadMedia(resource, source)
          break
        case 'browser':
          await this.loadBrowser(resource, source)
          break
        case 'alert':
          if (VIDEO_FILE.test(source.path ?? '')) await this.loadMedia(resource, source, false)
          else await this.loadImage(resource, source)
          break
        case 'game':
          if (source.gameMode === 'window') await this.loadCapture(resource, source)
          else this.followGame(resource, source)
          break
        case 'camera':
          await this.loadCamera(resource, source)
          break
        default:
          await this.loadCapture(resource, source)
      }
    } catch (err) {
      this.fail(resource, source, 'error', (err as Error).message || 'Could not open this source')
    }
    if (!resource.released) {
      this.tune(resource, this.latest(source))
      this.notify()
    }
  }

  /** The current settings of a source, which may have moved on while it loaded. */
  private latest(source: SceneSource): SceneSource {
    const config = this.config
    if (!config) return source
    const key = resourceKey(source)
    const wanted = key ? this.wanted(config).get(key) : undefined
    if (wanted) return wanted.source
    for (const scene of [...config.scenes, ...(config.draft?.scenes ?? [])]) {
      const found = paintedSources(scene).find((s) => s.id === source.id)
      if (found) return found
    }
    return source
  }

  /** Applies the settings that do not need the resource reopened. */
  private tune(resource: Resource, source: SceneSource): void {
    resource.strip?.apply(
      {
        volume: source.volume ?? 1,
        muted: !!source.muted,
        mono: !!source.mono,
        balance: source.balance ?? 0,
        delayMs: source.delayMs ?? 0,
        monitor: source.monitor ?? 'off'
      },
      source.visible && resource.onAir !== false
    )
    if (resource.kind === 'media' && resource.media instanceof HTMLVideoElement) {
      resource.media.loop = source.loop ?? true
      resource.media.playbackRate = Math.min(4, Math.max(0.1, source.speed ?? 1))
    }
    if (resource.kind === 'browser') {
      window.hydracast.muteBrowserSource(resource.key, !!source.muted || !source.visible)
    }
  }

  private async loadImage(resource: Resource, source: SceneSource): Promise<void> {
    const image = await this.readImage(source.path ?? '')
    if (resource.released) return
    if (!image) {
      this.fail(resource, source, 'missing', 'The image file could not be read')
      return
    }
    resource.media = image
    resource.width = image.naturalWidth
    resource.height = image.naturalHeight
    resource.status = 'ok'
    resource.detail = undefined
  }

  private async readImage(file: string): Promise<HTMLImageElement | null> {
    const url = await window.hydracast.readImage(file)
    if (!url) return null
    const image = new Image()
    image.src = url
    try {
      await image.decode()
    } catch {
      return null
    }
    return image
  }

  private async loadSlides(resource: Resource, source: SceneSource): Promise<void> {
    const loaded = await Promise.all((source.paths ?? []).map((file) => this.readImage(file)))
    if (resource.released) return
    const slides = loaded.filter((image): image is HTMLImageElement => image !== null)
    if (!slides.length) {
      this.fail(resource, source, 'missing', 'None of the images could be read')
      return
    }
    const order = slides.map((_, i) => i)
    if (source.shuffle) {
      for (let i = order.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1))
        ;[order[i], order[j]] = [order[j], order[i]]
      }
    }
    resource.slides = slides
    resource.order = order
    resource.startedAt = performance.now()
    // The box takes the shape of the first slide; the rest are fitted inside it.
    resource.width = slides[order[0]].naturalWidth
    resource.height = slides[order[0]].naturalHeight
    resource.status = 'ok'
    resource.detail = loaded.length > slides.length ? 'Some images could not be read' : undefined
  }

  /** `playing` false leaves the video at its start, for whoever will start it. */
  private async loadMedia(resource: Resource, source: SceneSource, playing = true): Promise<void> {
    const url = await window.hydracast.mediaUrl(source.path ?? '')
    if (resource.released) return

    const video = document.createElement('video')
    // Without this the frames would taint the canvas and end the recording.
    video.crossOrigin = 'anonymous'
    video.playsInline = true
    video.preload = 'auto'
    video.src = url

    await new Promise<void>((resolve, reject) => {
      video.addEventListener('loadedmetadata', () => resolve(), { once: true })
      video.addEventListener(
        'error',
        () => reject(new Error('This file is missing or in a format that cannot be played')),
        { once: true }
      )
    })
    if (resource.released) {
      video.removeAttribute('src')
      video.load()
      return
    }

    const { audio, mix } = this.ensureAudio()
    resource.node = audio.createMediaElementSource(video)
    resource.strip = new Strip(audio, mix, false)
    resource.node.connect(resource.strip.input)

    const resumeAt = source.restartOnActivate === false ? this.playheads.get(source.id) : undefined
    if (resumeAt && resumeAt < video.duration) video.currentTime = resumeAt

    resource.media = video
    resource.width = video.videoWidth
    resource.height = video.videoHeight
    resource.status = 'ok'
    resource.detail = undefined
    this.tune(resource, source)
    if (playing) await video.play()
    else video.loop = false
  }

  private async loadBrowser(resource: Resource, source: SceneSource): Promise<void> {
    if (!this.browserFrames) {
      this.browserFrames = window.hydracast.onBrowserFrame((frame) => {
        const target = this.resources.get(frame.key)
        if (!target || target.released || !target.surface) return
        const surface = target.surface
        if (surface.canvas.width !== frame.width || surface.canvas.height !== frame.height) {
          surface.canvas.width = frame.width
          surface.canvas.height = frame.height
          target.width = frame.width
          target.height = frame.height
        }
        // Chromium paints premultiplied BGRA; a canvas wants straight RGBA.
        const src = frame.data
        const out = new Uint8ClampedArray(src.length)
        for (let i = 0; i < src.length; i += 4) {
          const a = src[i + 3]
          if (a === 255) {
            out[i] = src[i + 2]
            out[i + 1] = src[i + 1]
            out[i + 2] = src[i]
          } else if (a > 0) {
            const k = 255 / a
            out[i] = src[i + 2] * k
            out[i + 1] = src[i + 1] * k
            out[i + 2] = src[i] * k
          }
          out[i + 3] = a
        }
        surface.putImageData(new ImageData(out, frame.w, frame.h), frame.x, frame.y)
        if (target.status !== 'ok') {
          target.status = 'ok'
          target.detail = undefined
          this.notify()
        }
      })
    }

    const canvas = document.createElement('canvas')
    canvas.width = Math.round(source.pageWidth ?? 1280)
    canvas.height = Math.round(source.pageHeight ?? 720)
    resource.surface = canvas.getContext('2d')!
    resource.media = canvas
    resource.width = canvas.width
    resource.height = canvas.height

    await window.hydracast.openBrowserSource(resource.key, {
      url: (source.url ?? '').trim(),
      width: canvas.width,
      height: canvas.height,
      fps: source.pageFps ?? 30,
      css: source.css ?? '',
      muted: !!source.muted
    })
    // Stays "loading" until the page paints its first frame.
  }

  private async loadCamera(resource: Resource, source: SceneSource): Promise<void> {
    const size = /^(\d+)x(\d+)$/.exec(source.resolution ?? '')
    const fps = source.cameraFps || this.config?.fps || 30
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        ...(source.deviceId ? { deviceId: { exact: source.deviceId } } : {}),
        width: { ideal: size ? Number(size[1]) : 1920 },
        height: { ideal: size ? Number(size[2]) : 1080 },
        frameRate: { ideal: fps }
      }
    })
    await this.attach(resource, stream, () => {
      this.fail(resource, source, 'missing', 'The camera was disconnected - waiting for it')
      this.notify()
    })
  }

  private async loadCapture(resource: Resource, source: SceneSource): Promise<void> {
    const kind = source.kind === 'display' ? 'display' : 'window'
    const available = await window.hydracast.listCaptureSources(false)
    if (resource.released) return
    const match = matchCapture(
      { kind, captureId: source.captureId, captureName: source.captureName },
      available
    )
    if (!match) {
      this.fail(
        resource,
        source,
        'missing',
        kind === 'window'
          ? `"${source.captureName ?? 'Window'}" is not open - it will appear when it is`
          : 'This display is not connected'
      )
      return
    }
    const stream = await this.openDesktop(match.id)
    // Game capture of one chosen window: the game audio channel hears it.
    if (source.kind === 'game') resource.target = match.id
    await this.attach(resource, stream, () => {
      this.fail(resource, source, 'missing', 'This source closed - waiting for it to return')
      this.notify()
    })
  }

  /**
   * Game capture in auto or fullscreen mode. Auto locks on to the window
   * recognised as a game - or, when none is, the one covering a monitor - and
   * holds it for as long as it exists, whatever else comes to the front; it
   * moves only when a different game is recognised. Fullscreen mode follows
   * whatever covers the screen and lets go the moment it stops.
   */
  private followGame(resource: Resource, source: SceneSource): void {
    resource.status = 'missing'
    resource.detail = 'Waiting for a game to go fullscreen'
    resource.target = null

    const tick = async (): Promise<void> => {
      if (resource.released || resource.busy) return
      resource.busy = true
      try {
        const auto = source.gameMode !== 'fullscreen'
        const found = await window.hydracast.findGameWindow(auto ? 'auto' : 'fullscreen')
        if (resource.released) return
        const want = auto ? pickGameTarget(found, resource.stream ? (resource.target ?? null) : null) : (found?.id ?? null)
        if (want === resource.target && (!want || resource.stream)) return

        this.dropStream(resource)
        resource.target = want
        if (!want) {
          resource.status = 'missing'
          resource.detail = 'Waiting for a game to go fullscreen'
        } else {
          try {
            const stream = await this.openDesktop(want)
            await this.attach(resource, stream, () => {
              window.hydracast.gameWindowGone(want)
              this.dropStream(resource)
              resource.target = null
              resource.status = 'missing'
              resource.detail = 'The game closed - waiting for the next one'
              this.notify()
            })
          } catch {
            window.hydracast.gameWindowGone(want)
            resource.target = null
            resource.status = 'missing'
            resource.detail = 'Found a game but could not capture it - try Display capture'
          }
        }
        this.notify()
      } finally {
        resource.busy = false
      }
    }
    resource.poll = setInterval(() => void tick(), GAME_POLL_MS)
    void tick()
  }

  /** Opens a display or window by Chromium's capture id. */
  private openDesktop(id: string): Promise<MediaStream> {
    // Electron's desktop capture predates getDisplayMedia and still takes its
    // source through these Chromium-specific constraints.
    return navigator.mediaDevices.getUserMedia({
      audio: false,
      video: {
        mandatory: {
          chromeMediaSource: 'desktop',
          chromeMediaSourceId: id,
          maxWidth: 3840,
          maxHeight: 2160,
          maxFrameRate: this.config?.fps ?? 30
        }
      }
    } as unknown as MediaStreamConstraints)
  }

  private openMicrophone(deviceId: string, noiseSuppression: boolean): Promise<MediaStream> {
    return navigator.mediaDevices.getUserMedia({
      audio: {
        ...(deviceId ? { deviceId: { exact: deviceId } } : {}),
        // These exist for calls. On a stream they pump the noise floor and
        // duck the voice whenever the game gets loud - so suppression is the
        // owner's choice per microphone, and the other two stay off.
        echoCancellation: false,
        noiseSuppression,
        autoGainControl: false
      },
      video: false
    })
  }

  private async openLoopback(): Promise<MediaStream> {
    // System audio is only offered alongside a desktop video track, which is
    // dropped as soon as the stream opens.
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { mandatory: { chromeMediaSource: 'desktop' } },
      video: { mandatory: { chromeMediaSource: 'desktop', maxWidth: 320, maxFrameRate: 1 } }
    } as unknown as MediaStreamConstraints)
    stream.getVideoTracks().forEach((t) => {
      t.stop()
      stream.removeTrack(t)
    })
    if (!stream.getAudioTracks().length) {
      throw new Error('No audio is available from this device')
    }
    return stream
  }

  /** Plays a video stream into a resource and keeps its size up to date. */
  private async attach(resource: Resource, stream: MediaStream, onEnded: () => void): Promise<void> {
    if (resource.released) {
      stream.getTracks().forEach((t) => t.stop())
      return
    }
    const video = document.createElement('video')
    video.muted = true
    video.playsInline = true
    video.srcObject = stream
    const measure = (): void => {
      if (resource.released || resource.media !== video || !video.videoWidth) return
      if (resource.width === video.videoWidth && resource.height === video.videoHeight) return
      resource.width = video.videoWidth
      resource.height = video.videoHeight
      this.notify()
    }
    video.addEventListener('resize', measure)
    // A closed window or an unplugged camera ends the track.
    stream.getVideoTracks()[0]?.addEventListener('ended', () => {
      if (!resource.released && resource.stream === stream) onEnded()
    })

    await video.play()
    if (resource.released) {
      stream.getTracks().forEach((t) => t.stop())
      return
    }
    resource.stream = stream
    resource.media = video
    resource.status = 'ok'
    resource.detail = undefined
    measure()
  }

  private dropStream(resource: Resource): void {
    resource.stream?.getTracks().forEach((t) => t.stop())
    resource.stream = null
    resource.media = null
    resource.width = 0
    resource.height = 0
  }

  /** Records why a source is not showing and, where it can recover, retries. */
  private fail(resource: Resource, source: SceneSource, status: SourceStatus, detail: string): void {
    if (resource.released) return
    this.dropStream(resource)
    resource.status = status
    resource.detail = detail
    // Files and pages do not come back on their own; devices and windows do.
    if (!['display', 'window', 'game', 'camera'].includes(source.kind)) return
    if (resource.retry) clearTimeout(resource.retry)
    resource.retry = setTimeout(() => {
      resource.retry = null
      if (!resource.released) void this.load(resource, this.latest(source))
    }, RETRY_MS)
  }

  private release(key: string): void {
    const resource = this.resources.get(key)
    if (!resource) return
    resource.released = true
    if (resource.retry) clearTimeout(resource.retry)
    if (resource.poll) clearInterval(resource.poll)
    resource.node?.disconnect()
    resource.strip?.dispose()
    resource.stream?.getTracks().forEach((t) => t.stop())
    if (resource.media instanceof HTMLVideoElement) {
      if (resource.kind === 'media' || resource.kind === 'alert') {
        if (resource.sourceId) this.playheads.set(resource.sourceId, resource.media.currentTime)
        resource.media.pause()
        resource.media.removeAttribute('src')
        resource.media.load()
      } else {
        resource.media.srcObject = null
      }
    }
    if (resource.kind === 'browser') window.hydracast.closeBrowserSource(key)
    this.resources.delete(key)
  }

  /** Re-reads the files behind text sources, so an outside edit shows up. */
  private readTextFiles(): void {
    const config = this.config
    if (!config) return
    const wanted = new Set<string>()
    for (const view of this.views(config)) {
      for (const source of sourcesInUse(view, activeScene(view))) {
        if (source.kind === 'text' && source.fromFile && source.path) wanted.add(source.path)
      }
    }
    for (const file of [...this.fileTexts.keys()]) {
      if (!wanted.has(file)) this.fileTexts.delete(file)
    }
    for (const file of wanted) {
      void window.hydracast.readText(file).then((text) => {
        const before = this.fileTexts.get(file)
        this.fileTexts.set(file, text)
        if ((before === undefined || before === null) !== (text === null)) this.notify()
      })
    }
  }

  /* -------------------------------------------------------------- text ---*/

  private fontOf(source: SceneSource, px: number): string {
    const family = (source.fontFamily || 'Segoe UI').replace(/["\\]/g, '')
    return `${source.italic ? 'italic ' : ''}${source.bold ? 700 : 400} ${px}px "${family}", "Segoe UI", system-ui, sans-serif`
  }

  /** What a text-like source says right now. */
  private textOf(source: SceneSource): string {
    let text: string
    switch (source.kind) {
      case 'viewers':
        text = `${source.prefix ?? ''}${this.feed.viewers >= 0 ? this.feed.viewers.toLocaleString() : '--'}`
        break
      case 'label':
        text = `${source.prefix ?? ''}${this.labelText(source)}`
        break
      case 'text':
        text = source.fromFile ? (this.fileTexts.get(source.path ?? '') ?? '') : (source.text ?? '')
        // A log another program appends to: only its tail is of interest.
        if (source.fromFile && (source.chatLines ?? 0) > 0) {
          text = text.replace(/\s+$/, '').split('\n').slice(-source.chatLines!).join('\n')
        }
        break
      default:
        text = source.text ?? ''
    }
    return source.uppercase ? text.toUpperCase() : text
  }

  private labelText(source: SceneSource): string {
    const kind = source.labelKind ?? 'uptime'
    if (kind === 'uptime') {
      const started = this.feed.sessionStartedAt
      return started ? fmtDuration(Date.now() - started) : '00:00:00'
    }
    if (kind === 'clock') {
      return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    }
    for (let i = this.feed.activity.length - 1; i >= 0; i--) {
      const event = this.feed.activity[i]
      if (event.kind !== kind) continue
      return event.amountLabel ? `${event.actor} (${event.amountLabel})` : event.actor
    }
    return '--'
  }

  /** The size of a block of text at the measuring size, with its extras. */
  private measure(text: string, source: SceneSource): { width: number; height: number; widths: number[] } {
    const font = this.fontOf(source, EM)
    const pad = source.background ? EM * 0.18 : 0
    const stroke = ((source.outline ?? 0) / 100) * EM
    const key = `${font}|${pad}|${stroke}|${text}`
    const cached = this.blocks.get(key)
    if (cached) return cached

    const lines = (text || ' ').split('\n')
    this.ctx.save()
    this.ctx.font = font
    const widths = lines.map((line) => this.ctx.measureText(line || ' ').width)
    this.ctx.restore()
    const block = {
      width: Math.max(1, ...widths) + pad * 2 + stroke,
      height: lines.length * LINE + pad + stroke,
      widths
    }
    if (this.blocks.size > 400) this.blocks.clear()
    this.blocks.set(key, block)
    return block
  }

  /**
   * Paints a block of text scaled to fit a box. A box that hugs its text is
   * filled exactly; a free box - a counter that changes width as it runs -
   * holds the text at its alignment instead of re-shaping itself.
   */
  private drawText(
    source: SceneSource,
    text: string,
    alpha: number,
    /** Lines painted in a colour of their own, as an alert does its name. */
    accent?: { lines: number[]; color: string }
  ): void {
    if (!text) return
    const ctx = this.ctx
    const block = this.measure(text, source)
    const fit = containRect(source, block.width, block.height)
    const align = source.align ?? 'left'
    const valign = source.valign ?? 'middle'
    const rect: Box = {
      ...fit,
      x:
        align === 'left'
          ? source.x
          : align === 'right'
            ? source.x + source.width - fit.width
            : fit.x,
      y:
        valign === 'top'
          ? source.y
          : valign === 'bottom'
            ? source.y + source.height - fit.height
            : fit.y
    }
    const k = rect.width / block.width
    const pad = (source.background ? EM * 0.18 : 0) * k
    const stroke = ((source.outline ?? 0) / 100) * EM * k

    if (source.background) {
      ctx.globalAlpha = alpha * (source.backgroundOpacity ?? 0.6)
      ctx.fillStyle = source.backgroundColor || '#000000'
      ctx.fillRect(rect.x, rect.y, rect.width, rect.height)
    }
    ctx.globalAlpha = alpha
    ctx.font = this.fontOf(source, EM * k)
    ctx.textBaseline = 'top'
    ctx.lineJoin = 'round'

    if (source.gradient) {
      const gradient = ctx.createLinearGradient(0, rect.y, 0, rect.y + rect.height)
      gradient.addColorStop(0, source.color || '#ffffff')
      gradient.addColorStop(1, source.color2 || '#7c5cff')
      ctx.fillStyle = gradient
    } else {
      ctx.fillStyle = source.color || '#ffffff'
    }

    const inner = rect.width - pad * 2 - stroke
    text.split('\n').forEach((line, i) => {
      const width = block.widths[i] * k
      const x =
        rect.x +
        pad +
        stroke / 2 +
        (align === 'center' ? (inner - width) / 2 : align === 'right' ? inner - width : 0)
      const y = rect.y + pad / 2 + stroke / 2 + (i * LINE + (LINE - EM) / 2) * k
      if (stroke > 0) {
        ctx.strokeStyle = source.outlineColor || '#000000'
        ctx.lineWidth = stroke
        ctx.strokeText(line, x, y)
      }
      if (accent?.lines.includes(i)) {
        const fill = ctx.fillStyle
        ctx.fillStyle = accent.color
        ctx.fillText(line, x, y)
        ctx.fillStyle = fill
      } else ctx.fillText(line, x, y)
    })
  }

  /** Breaks coloured runs into lines no wider than `maxWidth`. */
  private wrap(id: string, runs: Run[], font: string, maxWidth: number): Run[][] {
    const key = `${id}|${font}|${Math.round(maxWidth)}`
    const cached = this.wraps.get(key)
    if (cached) return cached

    const ctx = this.ctx
    ctx.save()
    ctx.font = font
    const lines: Run[][] = [[]]
    let used = 0
    for (const run of runs) {
      for (const word of run.text.split(/(\s+)/)) {
        if (!word) continue
        let piece = word
        let width = ctx.measureText(piece).width
        if (used + width > maxWidth && used > 0) {
          lines.push([])
          used = 0
          if (!piece.trim()) continue
        }
        // A single word wider than the box is cut rather than left to spill.
        while (width > maxWidth && piece.length > 1) {
          let cut = piece.length - 1
          while (cut > 1 && ctx.measureText(piece.slice(0, cut)).width > maxWidth) cut--
          lines[lines.length - 1].push({ text: piece.slice(0, cut), color: run.color })
          lines.push([])
          piece = piece.slice(cut)
          width = ctx.measureText(piece).width
        }
        lines[lines.length - 1].push({ text: piece, color: run.color })
        used += width
      }
    }
    ctx.restore()
    if (this.wraps.size > 600) this.wraps.clear()
    this.wraps.set(key, lines)
    return lines
  }

  /** Chat box and event list: newest at the bottom, older lines rising off the top. */
  private drawFeed(source: SceneSource, alpha: number): void {
    const ctx = this.ctx
    const size = Math.max(10, source.fontSize ?? 34)
    const lineHeight = size * 1.32
    const pad = size * 0.5
    const font = this.fontOf(source, size)
    const text = source.color || '#ffffff'
    const now = Date.now()
    const fade = (source.fadeAfter ?? 0) * 1000
    const upper = (s: string): string => (source.uppercase ? s.toUpperCase() : s)

    const entries: { id: string; at: number; runs: Run[] }[] =
      source.kind === 'chat'
        ? this.feed.messages.slice(-40).map((m) => ({
            id: m.id,
            at: m.timestamp,
            runs: [
              ...(source.showPlatform
                ? [{ text: `${PLATFORM_NAMES[m.platformKind]} `, color: PLATFORM_COLORS[m.platformKind] }]
                : []),
              { text: upper(m.author), color: m.authorColor || PLATFORM_COLORS[m.platformKind] },
              { text: upper(`: ${m.message}`), color: text }
            ]
          }))
        : this.feed.activity.slice(-40).map((e) => ({
            id: e.id,
            at: e.timestamp,
            runs: [
              ...(source.showPlatform
                ? [{ text: `${PLATFORM_NAMES[e.platformKind]} `, color: PLATFORM_COLORS[e.platformKind] }]
                : []),
              { text: upper(e.actor), color: PLATFORM_COLORS[e.platformKind] },
              { text: upper(` ${e.detail}${e.amountLabel ? ` - ${e.amountLabel}` : ''}`), color: text }
            ]
          }))

    ctx.save()
    ctx.beginPath()
    ctx.rect(source.x, source.y, source.width, source.height)
    ctx.clip()

    if (source.background) {
      ctx.globalAlpha = alpha * (source.backgroundOpacity ?? 0.45)
      ctx.fillStyle = source.backgroundColor || '#000000'
      ctx.fillRect(source.x, source.y, source.width, source.height)
    }

    ctx.font = font
    ctx.textBaseline = 'top'
    ctx.lineJoin = 'round'
    const stroke = ((source.outline ?? 0) / 100) * size
    let bottom = source.y + source.height - pad

    for (let i = entries.length - 1; i >= 0 && bottom > source.y; i--) {
      const entry = entries[i]
      let lineAlpha = alpha
      if (fade > 0) {
        const age = now - entry.at
        if (age > fade) continue
        // The last second of a line's life is spent fading out.
        lineAlpha *= Math.min(1, (fade - age) / 1000)
      }
      const lines = this.wrap(entry.id, entry.runs, font, source.width - pad * 2)
      bottom -= lines.length * lineHeight
      ctx.globalAlpha = lineAlpha
      lines.forEach((line, row) => {
        let x = source.x + pad
        const y = bottom + row * lineHeight + (lineHeight - size) / 2
        for (const run of line) {
          if (stroke > 0) {
            ctx.strokeStyle = source.outlineColor || '#000000'
            ctx.lineWidth = stroke
            ctx.strokeText(run.text, x, y)
          }
          ctx.fillStyle = run.color
          ctx.fillText(run.text, x, y)
          x += ctx.measureText(run.text).width
        }
      })
      bottom -= size * 0.18
    }
    ctx.restore()
  }

  /**
   * Discards waiting events that no alert box on screen would announce. Left
   * queued, an unwanted kind would hold up the ones behind it for its full
   * duration while showing nothing, and a scene without an alert box would
   * save them all up to replay when one finally appeared.
   */
  private pruneAlerts(config: StudioConfig): void {
    if (!this.alerts.length || this.alertShownAt) return
    const wanted = new Set<string>()
    for (const view of this.views(config)) {
      for (const source of sourcesInUse(view, activeScene(view))) {
        if (source.kind === 'alert' && source.visible) {
          for (const kind of source.alertKinds ?? []) wanted.add(kind)
        }
      }
    }
    while (
      this.alerts.length &&
      this.alerts[0].platformId !== 'test' &&
      !wanted.has(this.alerts[0].kind)
    ) {
      this.alerts.shift()
    }
  }

  /**
   * Alert box: the oldest waiting event, held for the source's duration. It
   * arrives and leaves with the source's animations, says what its template
   * says, and brings its picture and its sound with it.
   */
  private drawAlert(box: SceneSource, alpha: number): void {
    const event = this.alerts[0]
    if (!event) return
    const now = performance.now()
    if (!this.alertShownAt) {
      this.alertShownAt = now
      this.alertStarted.clear()
    }
    // The box as this kind of event has it: its own settings over the shared ones.
    const source = alertFor(box, event.kind)
    const timing = alertTiming(source)
    const elapsed = now - this.alertShownAt
    if (elapsed > timing.total) {
      this.alerts.shift()
      this.alertShownAt = 0
      return
    }
    // A test plays on the box it was asked of, whatever that box announces.
    const test = event.platformId === 'test'
    if (test ? box.id !== this.testBox : !(box.alertKinds ?? []).includes(event.kind)) return
    if (elapsed < timing.delay) return

    const key = resourceKey(source)
    const resource = key ? this.resources.get(key) : undefined
    if (!this.alertStarted.has(box.id)) {
      this.alertStarted.add(box.id)
      void this.playAlertSound(source)
      if (resource?.media instanceof HTMLVideoElement) {
        resource.media.currentTime = 0
        void resource.media.play().catch(() => undefined)
      }
    }

    const up = elapsed - timing.delay
    const left = timing.total - elapsed
    const frame =
      up < timing.enter
        ? animationFrame(source.enter, up / timing.enter, box, false)
        : left < timing.exit
          ? animationFrame(source.exit, 1 - left / timing.exit, box, true)
          : null

    const { lines } = formatAlert(source.template, {
      ...event,
      platform: PLATFORM_NAMES[event.platformKind],
      destination: this.feed.destinations?.[event.platformId] ?? PLATFORM_NAMES[event.platformKind]
    })
    const visual =
      resource && resource.status === 'ok' && resource.media && resource.width && resource.height
        ? resource
        : null

    this.withFrame(box, frame, alpha, (opacity) => {
      let area: Box = box
      if (visual) {
        const above = source.imagePlace !== 'behind'
        const picture = above ? { ...area, height: area.height * 0.58 } : area
        this.ctx.globalAlpha = opacity
        this.blit(visual.media!, containRect(picture, visual.width, visual.height))
        if (above) {
          area = { x: area.x, y: area.y + area.height * 0.6, width: area.width, height: area.height * 0.4 }
        }
      }
      // The words may arrive after the picture, and in their own way.
      const since = elapsed - timing.textAt
      if (since < 0) return
      const ms = Math.max(50, timing.enter || 350)
      const arriving =
        since < ms && source.textEnter && source.textEnter !== 'none'
          ? animationFrame(source.textEnter, since / ms, area, false)
          : null
      this.withFrame(area, arriving, opacity, (o) => this.drawRuns(source, area, lines, o, elapsed / 1000))
    })
  }

  /**
   * Paints an alert's words, scaled to fit a box and centred in it. Each value
   * filled into the template takes its own colour, and moves if the alert asks
   * its filled-in words to.
   */
  private drawRuns(
    source: SceneSource,
    box: Box,
    lines: AlertRun[][],
    alpha: number,
    clock: number
  ): void {
    if (!lines.length) return
    const ctx = this.ctx
    const text = (run: AlertRun): string => (source.uppercase ? run.text.toUpperCase() : run.text)
    ctx.save()
    ctx.font = this.fontOf(source, EM)
    const widths = lines.map((line) => line.reduce((sum, run) => sum + ctx.measureText(text(run)).width, 0))
    const pad = source.background ? EM * 0.18 : 0
    const outline = ((source.outline ?? 0) / 100) * EM
    const block = {
      width: Math.max(1, ...widths) + pad * 2 + outline,
      height: lines.length * LINE + pad + outline
    }
    const rect = containRect(box, block.width, block.height)
    const k = rect.width / block.width

    if (source.background) {
      ctx.globalAlpha = alpha * (source.backgroundOpacity ?? 0.6)
      ctx.fillStyle = source.backgroundColor || '#000000'
      ctx.fillRect(rect.x, rect.y, rect.width, rect.height)
    }
    ctx.globalAlpha = alpha
    ctx.font = this.fontOf(source, EM * k)
    ctx.textBaseline = 'top'
    ctx.lineJoin = 'round'

    const plain = source.color || '#ffffff'
    const colors: Record<string, string> = {
      name: source.accentColor || plain,
      destination: source.accentColor || plain,
      platform: source.accentColor || plain,
      amount: source.amountColor || source.accentColor || plain,
      message: source.messageColor || plain
    }
    const effect = source.textEffect ?? 'none'
    const em = EM * k
    const put = (value: string, x: number, y: number, color: string): void => {
      if (outline > 0) {
        ctx.strokeStyle = source.outlineColor || '#000000'
        ctx.lineWidth = outline * k
        ctx.strokeText(value, x, y)
      }
      ctx.fillStyle = color
      ctx.fillText(value, x, y)
    }

    let letter = 0
    lines.forEach((line, i) => {
      let x = rect.x + (rect.width - widths[i] * k) / 2
      const y = rect.y + (pad / 2 + outline / 2 + i * LINE + (LINE - EM) / 2) * k
      for (const run of line) {
        const value = text(run)
        const width = ctx.measureText(value).width
        const color = (run.token && colors[run.token]) || plain
        if (!run.token || effect === 'none') {
          put(value, x, y, color)
        } else if (effect === 'wave') {
          // Letter by letter, each a little behind the one before it.
          let at = x
          for (const char of value) {
            put(char, at, y + Math.sin(clock * 6 - letter * 0.55) * em * 0.09, color)
            at += ctx.measureText(char).width
            letter++
          }
        } else if (effect === 'bounce') {
          put(value, x, y - Math.abs(Math.sin(clock * 5)) * em * 0.16, color)
        } else if (effect === 'shake') {
          put(value, x + Math.sin(clock * 47) * em * 0.025, y + Math.cos(clock * 39) * em * 0.025, color)
        } else {
          const scale = 1 + 0.07 * Math.sin(clock * 6)
          ctx.save()
          ctx.translate(x + width / 2, y + em / 2)
          ctx.scale(scale, scale)
          put(value, -width / 2, -em / 2, color)
          ctx.restore()
        }
        x += width
      }
    })
    ctx.restore()
  }

  /** True when a source is in the scene that is on air, not only in the draft. */
  private isOnAir(sourceId: string): boolean {
    const config = this.config
    return !!config && sourcesInUse(config, activeScene(config)).some((s) => s.id === sourceId)
  }

  private async playAlertSound(source: SceneSource): Promise<void> {
    if (!source.soundPath) return
    try {
      const url = await window.hydracast.mediaUrl(source.soundPath)
      const sound = new Audio()
      sound.crossOrigin = 'anonymous'
      sound.src = url
      const { audio, mix } = this.ensureAudio()
      const node = audio.createMediaElementSource(sound)
      const strip = new Strip(audio, mix, false)
      node.connect(strip.input)
      strip.apply(
        {
          volume: source.volume ?? 1,
          muted: false,
          mono: false,
          balance: 0,
          delayMs: 0,
          monitor: source.monitor ?? 'off'
        },
        this.isOnAir(source.id)
      )
      const done = (): void => {
        node.disconnect()
        strip.dispose()
      }
      sound.addEventListener('ended', done, { once: true })
      sound.addEventListener('error', done, { once: true })
      await sound.play().catch(done)
    } catch {
      /* an alert without its sound is still an alert */
    }
  }

  /**
   * Shows an alert box what it looks like, without waiting for someone to
   * follow. It joins the queue behind whatever is on show.
   */
  testAlert(source: SceneSource, as?: string): void {
    const kind = (as ?? source.alertKinds?.[0] ?? 'follow') as ActivityEvent['kind']
    // A test replaces the test before it, so trying a setting does not queue up.
    const head = this.alerts[0]
    this.alerts = this.alerts.filter((event) => event.platformId !== 'test')
    if (head && head.platformId === 'test') this.alertShownAt = 0
    this.testBox = source.id
    const samples: Partial<Record<string, Partial<ActivityEvent>>> = {
      follow: { detail: 'just followed' },
      subscription: { detail: 'subscribed', amountLabel: 'Tier 1', message: 'Love the stream!' },
      gift: { detail: 'gifted subs', amountLabel: '5 subs' },
      cheer: { detail: 'cheered', amountLabel: '500 bits', message: 'Take my bits' },
      raid: { detail: 'is raiding', amountLabel: '42 viewers' },
      donation: { detail: 'tipped', amountLabel: '$5.00', message: 'Keep it up' }
    }
    this.alerts.splice(this.alertShownAt ? 1 : 0, 0, {
      id: `test-${Date.now()}`,
      platformId: 'test',
      platformKind: 'twitch',
      timestamp: Date.now(),
      kind,
      actor: 'Hydracast',
      detail: 'just followed',
      ...samples[kind]
    })
  }

  /* ---------------------------------------------------------- painting ---*/

  /** The studio as it is on air and, in studio mode, as it is being arranged. */
  private views(config: StudioConfig): StudioConfig[] {
    return config.draft ? [config, editedStudio(config)] : [config]
  }

  /**
   * How much work goes into the picture only the streamer sees. In studio mode
   * that is the draft: at 'low' it is painted a few times a second instead of
   * every frame, and at 'off' not at all. What is on air is always painted in full.
   */
  previewQuality: PreviewQuality = 'full'
  private frameCount = 0

  private draw(): void {
    const config = this.config
    if (!config) return
    this.pruneAlerts(config)
    const targets = [this.liveCtx, this.draftCtx]
    const frame = this.frameCount++
    const every = this.previewQuality === 'low' ? Math.max(1, Math.round(config.fps / PREVIEW_LOW_FPS)) : 1
    this.views(config).forEach((view, i) => {
      if (i === 1 && (this.previewQuality === 'off' || frame % every !== 0)) return
      const ctx = (this.ctx = targets[i])
      this.viewIndex = i
      ctx.globalAlpha = 1
      ctx.fillStyle = '#000'
      ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height)
      if (i === 0) this.paintLive(view)
      else this.paint(view, activeScene(view), 1, [])
      ctx.globalAlpha = 1
    })
    this.ctx = this.liveCtx
    this.viewIndex = 0
  }

  /* -------------------------------------------------------- transitions ---*/

  /**
   * Notices a scene going on show, on either canvas, and starts its sources'
   * arrival animations from that moment.
   */
  private noteActiveScenes(config: StudioConfig): void {
    const now = performance.now()
    this.views(config).forEach((view, i) => {
      const scene = activeScene(view)
      const was = this.activeIds[i]
      this.activeIds[i] = scene.id
      // Nothing arrives when the studio first opens; it is simply there.
      if (was === undefined || was === scene.id) return
      // Under a stinger the new scene is not seen until the cut.
      const stinger = i === 0 && this.transition?.settings.kind === 'stinger'
      const at = now + (stinger ? this.transition!.settings.cutMs : 0)
      for (const source of sourcesInUse(view, scene)) {
        this.shown.set(`${i}:${source.id}`, { visible: source.visible, at })
        if (i === 0 && source.kind === 'browser' && source.refreshOnActivate) this.refresh(source)
      }
    })
    if (!config.draft) this.activeIds.length = 1
    if (this.shown.size > 4000) this.shown.clear()
  }

  private beginTransition(settings: SceneTransition): void {
    this.endTransition()
    const snapshot = document.createElement('canvas')
    snapshot.width = this.canvas.width
    snapshot.height = this.canvas.height
    snapshot.getContext('2d')!.drawImage(this.canvas, 0, 0)
    const now = performance.now()
    const transition: Transition = {
      settings,
      snapshot,
      createdAt: now,
      startedAt: settings.kind === 'stinger' ? null : now,
      video: null,
      strip: null,
      cleanup: () => undefined
    }
    this.transition = transition
    if (settings.kind === 'stinger') void this.playStinger(transition)
  }

  /**
   * Plays the stinger's video over the change. Its sound goes into the mix,
   * to the streamer's speakers, or both - as its settings say.
   */
  private async playStinger(transition: Transition): Promise<void> {
    const current = (): boolean => this.transition === transition
    try {
      if (!transition.settings.path) throw new Error('no video chosen')
      const url = await window.hydracast.mediaUrl(transition.settings.path)
      if (!current()) return
      const video = document.createElement('video')
      video.crossOrigin = 'anonymous'
      video.playsInline = true
      video.preload = 'auto'
      video.src = url
      const { audio, mix } = this.ensureAudio()
      const node = audio.createMediaElementSource(video)
      const strip = new Strip(audio, mix, false)
      node.connect(strip.input)
      // A transition saved before stingers had a volume plays at full volume, to the stream.
      const volume = Number.isFinite(transition.settings.volume) ? transition.settings.volume : 1
      const monitor = transition.settings.monitor ?? 'off'
      strip.apply({ volume, muted: false, mono: false, balance: 0, delayMs: 0, monitor }, true)
      transition.strip = strip
      let cleaned = false
      transition.cleanup = () => {
        if (cleaned) return
        cleaned = true
        transition.strip = null
        node.disconnect()
        strip.dispose()
        video.pause()
        video.removeAttribute('src')
        video.load()
      }
      const finish = (): void => {
        if (current()) this.endTransition()
        else transition.cleanup()
      }
      video.addEventListener('ended', finish, { once: true })
      video.addEventListener('error', finish, { once: true })
      await video.play()
      if (!current()) {
        transition.cleanup()
        return
      }
      transition.video = video
      transition.startedAt = performance.now()
    } catch (err) {
      window.hydracast.studioLog('warn', `The stinger could not be played (${(err as Error).message})`)
      transition.cleanup()
      if (current()) this.endTransition()
    }
  }

  private endTransition(): void {
    const transition = this.transition
    this.transition = null
    transition?.cleanup()
  }

  /** Paints what is on air, through whatever scene change is under way. */
  private paintLive(view: StudioConfig): void {
    const ctx = this.ctx
    const scene = activeScene(view)
    const transition = this.transition
    if (!transition) {
      this.paint(view, scene, 1, [])
      return
    }
    const now = performance.now()
    const { settings, snapshot } = transition
    const { width, height } = ctx.canvas

    if (settings.kind === 'stinger') {
      const elapsed = transition.startedAt === null ? -1 : now - transition.startedAt
      // A video that never starts, or never ends, must not hold the old scene up.
      if ((transition.startedAt === null && now - transition.createdAt > 4000) || elapsed > 60000) {
        this.endTransition()
        this.paint(view, scene, 1, [])
        return
      }
      this.paint(view, scene, 1, [])
      ctx.globalAlpha = 1
      if (elapsed < settings.cutMs) ctx.drawImage(snapshot, 0, 0, width, height)
      if (transition.video) {
        try {
          ctx.drawImage(transition.video, 0, 0, width, height)
        } catch {
          /* between frames */
        }
      }
      return
    }

    const t = (now - (transition.startedAt ?? now)) / Math.max(50, settings.durationMs)
    if (t >= 1) {
      this.endTransition()
      this.paint(view, scene, 1, [])
      return
    }
    const e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
    const slide = SLIDES[settings.kind]
    if (slide) {
      // Both scenes travel together: the old one out, the new one in behind it.
      const x = slide[0] * e * width
      const y = slide[1] * e * height
      ctx.save()
      ctx.translate(x - slide[0] * width, y - slide[1] * height)
      this.paint(view, scene, 1, [])
      ctx.restore()
      ctx.globalAlpha = 1
      ctx.drawImage(snapshot, x, y, width, height)
      return
    }
    this.paint(view, scene, 1, [])
    ctx.globalAlpha = 1 - e
    if (settings.kind === 'zoom') {
      const k = 1 + 0.25 * e
      ctx.drawImage(snapshot, (width - width * k) / 2, (height - height * k) / 2, width * k, height * k)
    } else {
      ctx.drawImage(snapshot, 0, 0, width, height)
    }
  }

  /* ---------------------------------------------------------- painting ---*/

  /** Runs `paint` with the canvas moved, scaled and faded as a frame asks. */
  private withFrame(
    box: Box,
    frame: AnimationFrame | null,
    alpha: number,
    paint: (alpha: number) => void
  ): void {
    if (!frame) {
      paint(alpha)
      return
    }
    const ctx = this.ctx
    const cx = box.x + box.width / 2
    const cy = box.y + box.height / 2
    ctx.save()
    ctx.translate(cx + frame.dx, cy + frame.dy)
    ctx.scale(frame.scale, frame.scale)
    ctx.translate(-cx, -cy)
    paint(alpha * frame.alpha)
    ctx.restore()
  }

  private paint(config: StudioConfig, scene: Scene, alpha: number, trail: string[]): void {
    const now = performance.now()
    for (const source of paintedSources(scene)) {
      let frame: AnimationFrame | null = null
      // An alert box's animations belong to each alert, not to the box.
      if (source.kind !== 'alert') {
        const key = `${this.viewIndex}:${source.id}`
        let state = this.shown.get(key)
        if (!state) {
          state = { visible: source.visible, at: -Infinity }
          this.shown.set(key, state)
        } else if (state.visible !== source.visible) {
          state.visible = source.visible
          state.at = now
        }
        const t = (now - state.at) / Math.max(50, source.animMs ?? 400)
        const kind = source.visible ? source.enter : source.exit
        if (t < 1 && kind && kind !== 'none') {
          frame = animationFrame(kind, t, source, !source.visible)
        }
      }
      // A hidden source is painted only for as long as it takes to leave.
      if ((!source.visible && !frame) || source.opacity <= 0) continue
      this.withFrame(source, frame, alpha * source.opacity, (opacity) =>
        this.paintTransformed(config, scene, source, opacity, trail)
      )
    }
  }

  /**
   * Paints a source through its transform, blending mode and filters. A source
   * with none of them - most of them - is painted straight through.
   */
  private paintTransformed(
    config: StudioConfig,
    scene: Scene,
    source: SceneSource,
    opacity: number,
    trail: string[]
  ): void {
    const ctx = this.ctx
    const filters = source.filters
    const rotation = source.rotation ?? 0
    const flipped = !!source.flipH || !!source.flipV
    const blend = BLENDS[source.blend ?? 'normal']
    const mask = filterOf(filters, 'mask')
    const scroll = filterOf(filters, 'scroll')
    // Under a mask a shadow is cast by the mask's shape, so it is drawn here
    // rather than by the canvas filter, which the mask would cut off.
    const css = cssFilter(filters, !!mask)
    const shadow = mask ? filterOf(filters, 'shadow') : null
    if (!rotation && !flipped && !blend && !mask && !scroll && !css) {
      this.paintSource(config, scene, source, opacity, trail)
      return
    }

    ctx.save()
    if (rotation || flipped) {
      const cx = source.x + source.width / 2
      const cy = source.y + source.height / 2
      ctx.translate(cx, cy)
      if (rotation) ctx.rotate((rotation * Math.PI) / 180)
      if (flipped) ctx.scale(source.flipH ? -1 : 1, source.flipV ? -1 : 1)
      ctx.translate(-cx, -cy)
    }
    if (blend) ctx.globalCompositeOperation = blend

    const outline = (): void => {
      ctx.beginPath()
      if (mask?.shape === 'ellipse') {
        ctx.ellipse(
          source.x + source.width / 2,
          source.y + source.height / 2,
          source.width / 2,
          source.height / 2,
          0,
          0,
          Math.PI * 2
        )
      } else if (mask) {
        ctx.roundRect(source.x, source.y, source.width, source.height, maskRadius(mask, source.width, source.height))
      } else ctx.rect(source.x, source.y, source.width, source.height)
    }

    if (shadow) {
      // Only the shadow is wanted, so the shape that casts it is drawn off the
      // canvas and its shadow thrown back on. Shadow offsets are in canvas
      // pixels whatever the transform, which is what makes this exact.
      const away = ctx.canvas.width * 2
      ctx.save()
      ctx.setTransform(new DOMMatrix().translate(-away, 0).multiply(ctx.getTransform()))
      ctx.globalAlpha = opacity
      ctx.shadowColor = shadow.shadowColor ?? '#000000'
      ctx.shadowBlur = (shadow.shadowBlur ?? 0) * 2
      ctx.shadowOffsetX = away + (shadow.shadowX ?? 0)
      ctx.shadowOffsetY = shadow.shadowY ?? 0
      ctx.fillStyle = '#000'
      outline()
      ctx.fill()
      ctx.restore()
    }

    if (mask || scroll) {
      outline()
      ctx.clip()
    }
    if (css) ctx.filter = css

    if (scroll) {
      const { dx, dy } = scrollOffset(scroll, performance.now() / 1000, source.width, source.height)
      for (const ox of dx ? [dx, dx - source.width] : [0]) {
        for (const oy of dy ? [dy, dy - source.height] : [0]) {
          ctx.save()
          ctx.translate(ox, oy)
          this.paintSource(config, scene, source, opacity, trail)
          ctx.restore()
        }
      }
    } else this.paintSource(config, scene, source, opacity, trail)
    ctx.restore()
  }

  private paintSource(
    config: StudioConfig,
    scene: Scene,
    source: SceneSource,
    opacity: number,
    trail: string[]
  ): void {
    const ctx = this.ctx
    ctx.globalAlpha = opacity

    switch (source.kind) {
      case 'color':
        ctx.fillStyle = source.color || '#7c5cff'
        ctx.fillRect(source.x, source.y, source.width, source.height)
        return
      case 'text':
      case 'viewers':
      case 'label':
        this.drawText(source, this.textOf(source), opacity)
        return
      case 'chat':
      case 'events':
        this.drawFeed(source, opacity)
        return
      case 'alert':
        this.drawAlert(source, opacity)
        return
      case 'scene': {
        const nested = config.scenes.find((s) => s.id === source.sceneId)
        // A scene that contains itself would paint forever.
        if (!nested || nested.id === scene.id || trail.includes(nested.id)) return
        const rect = contentRect(source, config.width, config.height)
        ctx.save()
        ctx.beginPath()
        ctx.rect(rect.x, rect.y, rect.width, rect.height)
        ctx.clip()
        ctx.translate(rect.x, rect.y)
        ctx.scale(rect.width / config.width, rect.height / config.height)
        this.paint(config, nested, opacity, [...trail, scene.id])
        ctx.restore()
        return
      }
    }

    const key = resourceKey(source)
    const resource = key ? this.resources.get(key) : undefined
    if (!resource || resource.status !== 'ok') return

    if (resource.slides && resource.order) {
      this.drawSlides(source, resource, opacity)
      return
    }
    if (!resource.media || !resource.width || !resource.height) return
    if (
      resource.media instanceof HTMLVideoElement &&
      resource.media.ended &&
      source.kind === 'media' &&
      source.hideWhenDone
    ) {
      return
    }

    let media: CanvasImageSource = resource.media
    let width = resource.width
    let height = resource.height
    const chroma = filterOf(source.filters, 'chroma')
    if (chroma) {
      let keyer = this.keyers.get(source.id)
      if (!keyer) this.keyers.set(source.id, (keyer = new Keyer()))
      const keyed = keyer.render(resource.media, width, height, chroma)
      if (keyed) {
        media = keyed
        width = keyed.width
        height = keyed.height
      }
    }
    const part = croppedRect(source, width, height)
    this.blit(media, contentRect(source, part.width, part.height), part)
  }

  /** Draws a picture, or the `part` of it a crop leaves, into a rectangle. */
  private blit(media: CanvasImageSource, rect: Box, part?: Box): void {
    try {
      if (part) {
        this.ctx.drawImage(media, part.x, part.y, part.width, part.height, rect.x, rect.y, rect.width, rect.height)
      } else this.ctx.drawImage(media, rect.x, rect.y, rect.width, rect.height)
    } catch {
      /* a video between frames has nothing to draw this tick */
    }
  }

  private drawSlides(source: SceneSource, resource: Resource, alpha: number): void {
    const slides = resource.slides!
    const order = resource.order!
    const hold = Math.max(200, source.slideMs ?? 5000)
    const elapsed = performance.now() - (resource.startedAt ?? 0)
    let step = Math.floor(elapsed / hold)
    if (!(source.loop ?? true)) {
      if (source.hideWhenDone && step >= order.length) return
      step = Math.min(step, order.length - 1)
    }
    const into = elapsed - step * hold
    const current = slides[order[step % order.length]]
    const draw = (image: HTMLImageElement, a: number): void => {
      this.ctx.globalAlpha = a
      const part = croppedRect(source, image.naturalWidth, image.naturalHeight)
      this.blit(image, contentRect(source, part.width, part.height), part)
    }

    const fade = source.transition === 'cut' ? 0 : Math.min(hold, source.transitionMs ?? 700)
    if (fade > 0 && step > 0 && into < fade && order.length > 1) {
      const previous = slides[order[(step - 1) % order.length]]
      const t = into / fade
      draw(previous, alpha * (1 - t))
      draw(current, alpha * t)
      return
    }
    draw(current, alpha)
  }

  /* ------------------------------------------------------------- audio ---*/

  /**
   * The mix always carries a track, even with every channel off. A recording
   * that starts without audio has no audio track for its whole life, and the
   * platforms reject a stream with none.
   */
  private ensureAudio(): { audio: AudioContext; mix: MediaStreamAudioDestinationNode } {
    if (!this.audio || !this.mix) {
      this.audio = new AudioContext({ sampleRate: 48000 })
      this.mix = this.audio.createMediaStreamDestination()
      const silence = this.audio.createConstantSource()
      const mute = this.audio.createGain()
      mute.gain.value = 0
      silence.connect(mute).connect(this.mix)
      silence.start()
    }
    if (this.audio.state === 'suspended') void this.audio.resume()
    return { audio: this.audio, mix: this.mix }
  }

  /** Loads the gate and the PCM player. Without them a channel still works, ungated. */
  private ensureWorklets(): Promise<boolean> {
    if (!this.worklets) {
      const { audio } = this.ensureAudio()
      const url = URL.createObjectURL(new Blob([AUDIO_WORKLETS], { type: 'text/javascript' }))
      this.worklets = audio.audioWorklet.addModule(url).then(
        () => true,
        (err: Error) => {
          window.hydracast.studioLog('warn', `Audio processing could not be loaded (${err.message})`)
          return false
        }
      )
    }
    return this.worklets
  }

  /** How a mixer channel is doing. */
  channelInfo(id: string): SourceInfo {
    const channel = this.channels.get(id)
    return channel ? { status: channel.status, detail: channel.detail } : { status: 'loading' }
  }

  /**
   * Peak level of a mixer channel, or of a media source, after its fader. 0-1.
   * `transition` is a stinger's sound while one plays.
   */
  level(id: string): number {
    let analyser = id === 'transition' ? this.transition?.strip?.analyser : this.channels.get(id)?.strip?.analyser
    if (!analyser) {
      for (const resource of this.resources.values()) {
        if (resource.sourceId === id && resource.strip) analyser = resource.strip.analyser
      }
    }
    if (!analyser) return 0
    analyser.getFloatTimeDomainData(this.meterBuffer)
    let peak = 0
    for (let i = 0; i < this.meterBuffer.length; i++) {
      const v = Math.abs(this.meterBuffer[i])
      if (v > peak) peak = v
    }
    return Math.min(1, peak)
  }

  /**
   * The window Game capture is showing on air, as Chromium names it
   * (`window:<handle>:0`), or null while it shows no game. A game only being
   * arranged in studio mode is not heard: its picture is not on air either.
   */
  private gameTarget(): string | null {
    for (const resource of this.resources.values()) {
      if (resource.kind !== 'game' || resource.released || resource.onAir === false) continue
      if (resource.stream && resource.target) return resource.target
    }
    return null
  }

  /** Moves the game audio channels on to the game Game capture now shows. */
  private followGameAudio(): void {
    const target = this.gameTarget()
    if (target === this.gameAudioTarget) return
    this.gameAudioTarget = target
    if (this.config?.audio.channels.some((c) => c.kind === 'game')) {
      this.syncChannels(channelsOnAir(this.config))
    }
  }

  /** What a channel has open; a change to it means opening the channel again. */
  private channelKey(config: AudioChannel): string {
    switch (config.kind) {
      case 'input':
        return `input:${config.deviceId}:${config.noiseSuppression}`
      case 'app':
        return `app:${config.deviceId.toLowerCase()}`
      case 'game':
        return `game:${this.gameTarget() ?? ''}`
      default:
        return `output:${config.deviceId}`
    }
  }

  private syncChannels(wanted: AudioChannel[]): void {
    this.gameAudioTarget = this.gameTarget()
    for (const id of [...this.channels.keys()]) {
      if (!wanted.some((c) => c.id === id)) this.releaseChannel(id)
    }
    for (const config of wanted) {
      // Only what needs the device reopened; the rest is applied to it live.
      const key = this.channelKey(config)
      const existing = this.channels.get(config.id)
      if (existing && existing.key === key) {
        existing.strip?.apply(config, true)
        continue
      }
      this.releaseChannel(config.id)
      const channel: Channel = {
        key,
        stream: null,
        node: null,
        strip: null,
        capturing: null,
        status: 'loading',
        retry: null
      }
      this.channels.set(config.id, channel)
      void this.openChannel(config.id, channel, config)
    }
  }

  private channelConfig(id: string): AudioChannel | undefined {
    return this.config ? channelsOnAir(this.config).find((c) => c.id === id) : undefined
  }

  private async openChannel(id: string, channel: Channel, config: AudioChannel): Promise<void> {
    const current = (): boolean => this.channels.get(id) === channel
    channel.status = 'loading'
    channel.detail = undefined
    this.notify()

    try {
      const { audio, mix } = this.ensureAudio()
      const worklets = await this.ensureWorklets()
      if (!current()) return

      let node: AudioNode
      if (config.kind === 'input') {
        const stream = await this.openInput(config)
        if (!current()) {
          stream.getTracks().forEach((t) => t.stop())
          return
        }
        channel.stream = stream
        stream.getAudioTracks()[0]?.addEventListener('ended', () => {
          if (current() && channel.stream === stream) {
            this.failChannel(id, channel, 'missing', 'This device was disconnected - waiting for it')
          }
        })
        node = audio.createMediaStreamSource(stream)
      } else if (config.kind === 'app' || config.kind === 'game') {
        const target = config.kind === 'app' ? `app:${config.deviceId}` : gameWindowId(this.gameTarget())
        if (!target) {
          // Nothing to retry: the channel opens again when Game capture finds a game.
          channel.key = this.channelKey(config)
          channel.status = 'missing'
          channel.detail = 'No game is being captured - add Game capture to the scene on air'
          this.notify()
          return
        }
        node = await this.openProgram(channel, target, worklets)
        if (!current()) {
          this.dropChannel(channel)
          return
        }
      } else {
        node = await this.openOutput(channel, config, worklets)
        if (!current()) {
          this.dropChannel(channel)
          return
        }
      }

      channel.node = node
      channel.strip = new Strip(audio, mix, worklets)
      node.connect(channel.strip.input)
      channel.strip.apply(this.channelConfig(id) ?? config, true)
      channel.status = 'ok'
      channel.detail = undefined
    } catch (err) {
      if (!current()) return
      this.failChannel(id, channel, 'error', (err as Error).message || 'Could not open this audio device')
      return
    }
    this.notify()
  }

  /**
   * Opens a microphone or line in. Device ids change - a driver update or
   * another USB port is enough - so a device that is not found by id is looked
   * for again by the name it had.
   */
  private async openInput(config: AudioChannel): Promise<MediaStream> {
    try {
      return await this.openMicrophone(config.deviceId, config.noiseSuppression)
    } catch (err) {
      if (!config.deviceId || !config.deviceName) throw err
      const all = await navigator.mediaDevices.enumerateDevices()
      const renamed = all.find((d) => d.kind === 'audioinput' && d.label === config.deviceName)
      if (!renamed || renamed.deviceId === config.deviceId) {
        throw new Error(`${config.deviceName} is not connected`)
      }
      return this.openMicrophone(renamed.deviceId, config.noiseSuppression)
    }
  }

  /**
   * Captures what an output device is playing. The main process does the
   * capturing and sends raw samples; a worklet plays them into the graph.
   */
  private async openOutput(
    channel: Channel,
    config: AudioChannel,
    worklets: boolean
  ): Promise<AudioNode> {
    const { audio } = this.ensureAudio()
    const api = window.hydracast
    let failure = worklets ? '' : 'Audio processing is unavailable'

    if (worklets) {
      let deviceId = config.deviceId
      let opened = await api.openOutputCapture(deviceId)
      if (opened.error && deviceId && config.deviceName) {
        const devices: AudioDevice[] = await api.listOutputDevices()
        const renamed = devices.find((d) => d.name === config.deviceName && d.id !== deviceId)
        if (renamed) {
          deviceId = renamed.id
          opened = await api.openOutputCapture(deviceId)
        }
      }
      if (!opened.error) {
        channel.capturing = deviceId
        this.listenForOutput()
        return new AudioWorkletNode(audio, 'hydra-pcm', {
          numberOfInputs: 0,
          outputChannelCount: [2],
          processorOptions: { rate: opened.rate }
        })
      }
      failure = opened.error
    }

    // The default output can also be had from Chromium itself.
    if (!config.deviceId) {
      try {
        const stream = await this.openLoopback()
        channel.stream = stream
        return audio.createMediaStreamSource(stream)
      } catch {
        /* report the helper's reason, which says more */
      }
    }
    throw new Error(failure || 'Could not capture this output device')
  }

  /**
   * Captures one program's sound: `app:<program>.exe`, or `window:<handle>`
   * for the program that owns a window. Played like an output device.
   */
  private async openProgram(channel: Channel, target: string, worklets: boolean): Promise<AudioNode> {
    if (!worklets) throw new Error('Audio processing is unavailable')
    const { audio } = this.ensureAudio()
    const opened = await window.hydracast.openOutputCapture(target)
    if (opened.error) throw new Error(opened.error)
    channel.capturing = target
    this.listenForOutput()
    return new AudioWorkletNode(audio, 'hydra-pcm', {
      numberOfInputs: 0,
      outputChannelCount: [2],
      processorOptions: { rate: opened.rate }
    })
  }

  /** Routes captured output samples to the channels playing that device. */
  private listenForOutput(): void {
    if (this.outputEvents.length) return
    this.outputEvents = [
      window.hydracast.onOutputData((deviceId, data) => {
        for (const channel of this.channels.values()) {
          if (channel.capturing !== deviceId || !(channel.node instanceof AudioWorkletNode)) continue
          // Copied: the bytes may sit at an odd offset of a shared buffer,
          // and each player takes ownership of what it is sent.
          const samples = data.slice().buffer
          channel.node.port.postMessage(samples, [samples])
        }
      }),
      window.hydracast.onOutputEnd((deviceId, detail) => {
        for (const [id, channel] of this.channels) {
          if (channel.capturing !== deviceId) continue
          channel.capturing = null
          this.failChannel(id, channel, 'missing', detail || 'This device stopped - waiting for it')
        }
      })
    ]
  }

  /** Records why a channel is silent and tries it again shortly. */
  private failChannel(id: string, channel: Channel, status: SourceStatus, detail: string): void {
    this.dropChannel(channel)
    channel.status = status
    channel.detail = detail
    if (channel.retry) clearTimeout(channel.retry)
    channel.retry = setTimeout(() => {
      channel.retry = null
      const config = this.channelConfig(id)
      if (config && this.channels.get(id) === channel) void this.openChannel(id, channel, config)
    }, this.channelConfig(id)?.kind === 'app' ? APP_RETRY_MS : RETRY_MS)
    this.notify()
  }

  /** Lets go of a channel's device, keeping its place on the mixer. */
  private dropChannel(channel: Channel): void {
    channel.node?.disconnect()
    channel.strip?.dispose()
    channel.stream?.getTracks().forEach((t) => t.stop())
    if (channel.capturing !== null) {
      const deviceId = channel.capturing
      channel.capturing = null
      const shared = [...this.channels.values()].some((c) => c !== channel && c.capturing === deviceId)
      if (!shared) window.hydracast.closeOutputCapture(deviceId)
    }
    channel.node = null
    channel.strip = null
    channel.stream = null
  }

  private releaseChannel(id: string): void {
    const channel = this.channels.get(id)
    if (!channel) return
    if (channel.retry) clearTimeout(channel.retry)
    this.channels.delete(id)
    this.dropChannel(channel)
  }

  /* ---------------------------------------------------------- encoding ---*/

  get encoding(): boolean {
    return this.recorder !== null
  }

  /**
   * Starts recording the canvas and the mix, handing each piece to the main
   * process as it is produced. `generation` tags the pieces so the encoder can
   * tell this recording from the one before it.
   */
  startEncoding(generation: number): void {
    this.stopEncoding()
    const config = this.config
    if (!config) return
    this.resize()

    const type = RECORDER_TYPES.slice(this.recorderType).find((t) => MediaRecorder.isTypeSupported(t))
    if (!type) {
      window.hydracast.studioLog('error', 'This build of Chromium cannot record the studio canvas')
      return
    }

    const { mix } = this.ensureAudio()
    const picture = this.canvas.captureStream(config.fps)
    const stream = new MediaStream([...picture.getVideoTracks(), ...mix.stream.getAudioTracks()])

    // Recorded well above the target because this is an intermediate: the
    // encoder compresses it again to the real bitrate, and whatever is lost
    // here is lost twice.
    const videoBitsPerSecond = Math.min(40_000_000, Math.max(12_000_000, config.videoBitrate * 2500))
    let recorder: MediaRecorder
    try {
      recorder = new MediaRecorder(stream, {
        mimeType: type,
        videoBitsPerSecond,
        audioBitsPerSecond: 256_000
      })
    } catch (err) {
      picture.getTracks().forEach((t) => t.stop())
      this.recorderType += 1
      void window.hydracast.restartStudio(
        `Could not record as ${type} (${(err as Error).message}) - trying another format`
      )
      return
    }

    // Blobs are read asynchronously; chaining keeps the pieces in the order
    // they were produced, which a container format cannot survive without.
    let queue = Promise.resolve()
    recorder.ondataavailable = (event) => {
      const blob = event.data
      if (!blob.size) return
      queue = queue.then(async () => {
        const buffer = await blob.arrayBuffer()
        if (this.recorder === recorder) window.hydracast.sendStudioChunk(generation, buffer)
      })
    }
    recorder.onerror = () => {
      if (this.recorder !== recorder) return
      this.recorderType += 1
      this.stopEncoding()
      void window.hydracast.restartStudio(`Recording as ${type} failed - trying another format`)
    }

    this.recorder = recorder
    this.recorderStream = picture
    recorder.start(100)
  }

  stopEncoding(): void {
    const recorder = this.recorder
    if (!recorder) return
    this.recorder = null
    try {
      if (recorder.state !== 'inactive') recorder.stop()
    } catch {
      /* already stopped */
    }
    this.recorderStream?.getTracks().forEach((t) => t.stop())
    this.recorderStream = null
    this.resize()
  }
}

/** The one compositor. A second would open every capture twice. */
export const compositor = new Compositor()
