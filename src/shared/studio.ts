/**
 * The built-in studio: scenes made of sources, composited inside Hydracast and
 * published into its own local ingest.
 *
 * Everything downstream of the ingest - the relays, the per-destination
 * bitrates, the stats - is unchanged, because the studio is simply one more
 * encoder publishing to rtmp://127.0.0.1. That is what lets it sit beside the
 * Streamlabs / OBS path instead of replacing it.
 *
 * The model and its geometry live here, free of DOM and Electron, so the rules
 * that decide where a source lands on screen can be unit tested.
 */
import type { EncoderKind } from './types'

export type SourceKind =
  | 'display'
  | 'window'
  | 'game'
  | 'camera'
  | 'image'
  | 'slideshow'
  | 'media'
  | 'text'
  | 'color'
  | 'browser'
  | 'scene'
  | 'folder'
  | 'chat'
  | 'events'
  | 'alert'
  | 'viewers'
  | 'label'

export const SOURCE_KINDS: { kind: SourceKind; label: string; description: string }[] = [
  { kind: 'game', label: 'Game capture', description: 'A game running fullscreen or in a window' },
  { kind: 'display', label: 'Display capture', description: 'An entire monitor' },
  { kind: 'window', label: 'Window capture', description: 'One application window' },
  { kind: 'camera', label: 'Video capture device', description: 'Webcam or capture card' },
  { kind: 'image', label: 'Image', description: 'A picture, overlay or logo' },
  { kind: 'slideshow', label: 'Image slide show', description: 'Several images in rotation' },
  { kind: 'media', label: 'Media file', description: 'A video or audio file' },
  { kind: 'text', label: 'Text', description: 'A caption, or the contents of a file' },
  { kind: 'color', label: 'Color block', description: 'A solid block of colour' },
  { kind: 'browser', label: 'Browser source', description: 'A web page - overlays and alerts' },
  { kind: 'scene', label: 'Scene', description: 'Another scene, nested in this one' },
  { kind: 'folder', label: 'Folder', description: 'Groups sources to hide, lock and move together' },
  { kind: 'chat', label: 'Chat box', description: 'Live chat from every platform' },
  { kind: 'events', label: 'Event list', description: 'Recent follows, subs, gifts and raids' },
  { kind: 'alert', label: 'Alert box', description: 'Pops up each new follow, sub or raid' },
  { kind: 'viewers', label: 'Viewer count', description: 'Viewers across every destination' },
  { kind: 'label', label: 'Stream label', description: 'Uptime, clock or latest supporter' }
]

export type SourceGroup =
  | 'essentials'
  | 'captures'
  | 'media'
  | 'drawings'
  | 'widgets'
  | 'advanced'

/**
 * How the "add a source" dialog is arranged. Essentials repeats the handful
 * most streams start from, so a kind may appear in more than one group.
 */
export const SOURCE_GROUPS: { id: SourceGroup; label: string; kinds: SourceKind[] }[] = [
  { id: 'essentials', label: 'Essentials', kinds: ['game', 'display', 'camera', 'alert', 'chat'] },
  { id: 'captures', label: 'Captures', kinds: ['game', 'display', 'window', 'camera'] },
  { id: 'media', label: 'Media', kinds: ['media', 'image', 'slideshow'] },
  { id: 'drawings', label: 'Text & drawings', kinds: ['text', 'color'] },
  { id: 'widgets', label: 'Widgets', kinds: ['alert', 'chat', 'events', 'viewers', 'label'] },
  { id: 'advanced', label: 'Advanced', kinds: ['browser', 'scene', 'folder'] }
]

export function sourceKindLabel(kind: SourceKind): string {
  return SOURCE_KINDS.find((k) => k.kind === kind)?.label ?? kind
}

/** A folder organises the list; it has no box on the canvas. */
export function isVisual(kind: SourceKind): boolean {
  return kind !== 'folder'
}

/**
 * Whether a source's box takes the shape of its content.
 *
 * A capture, an image or a line of fixed text has a shape of its own and is
 * never stretched, so its box hugs it. A chat box or a colour block is whatever
 * size it is dragged to - and so is text that changes by itself, such as an
 * uptime counter, because a box that re-shaped itself every second would never
 * stay where it was put.
 */
export function hugsItsContent(source: Pick<SceneSource, 'kind' | 'fromFile'>): boolean {
  switch (source.kind) {
    case 'display':
    case 'window':
    case 'game':
    case 'camera':
    case 'image':
    case 'slideshow':
    case 'media':
    case 'browser':
    case 'scene':
      return true
    case 'text':
      return !source.fromFile
    default:
      return false
  }
}

export type GameMode = 'auto' | 'fullscreen' | 'window'

/** How a source arrives or leaves. A slide is named for the way it travels. */
export type AnimationKind =
  | 'none'
  | 'fade'
  | 'slide-left'
  | 'slide-right'
  | 'slide-up'
  | 'slide-down'
  | 'zoom'
  | 'pop'

export const ANIMATIONS: { value: AnimationKind; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: 'fade', label: 'Fade' },
  { value: 'slide-left', label: 'Slide left' },
  { value: 'slide-right', label: 'Slide right' },
  { value: 'slide-up', label: 'Slide up' },
  { value: 'slide-down', label: 'Slide down' },
  { value: 'zoom', label: 'Zoom' },
  { value: 'pop', label: 'Pop' }
]

/** How one scene gives way to the next. A stinger is a video played over the cut. */
export type TransitionKind =
  | 'cut'
  | 'fade'
  | 'slide-left'
  | 'slide-right'
  | 'slide-up'
  | 'slide-down'
  | 'zoom'
  | 'stinger'

export const TRANSITIONS: { value: TransitionKind; label: string }[] = [
  { value: 'cut', label: 'Cut' },
  { value: 'fade', label: 'Fade' },
  { value: 'slide-left', label: 'Slide left' },
  { value: 'slide-right', label: 'Slide right' },
  { value: 'slide-up', label: 'Slide up' },
  { value: 'slide-down', label: 'Slide down' },
  { value: 'zoom', label: 'Zoom' },
  { value: 'stinger', label: 'Stinger video' }
]

export interface SceneTransition {
  kind: TransitionKind
  durationMs: number
  /** Stinger: a video, normally with transparency, played over the change. */
  path: string
  /** Stinger: how far into the video the scene underneath is swapped, ms. */
  cutMs: number
}

export const DEFAULT_TRANSITION: SceneTransition = { kind: 'cut', durationMs: 400, path: '', cutMs: 500 }

export const MAX_TRANSITION_MS = 5000
export type TextAlign = 'left' | 'center' | 'right'
export type LabelKind =
  | 'uptime'
  | 'clock'
  | 'follow'
  | 'subscription'
  | 'gift'
  | 'cheer'
  | 'raid'
  | 'donation'

/** The activity kinds an alert box can announce. */
export const ALERT_KINDS = ['follow', 'subscription', 'gift', 'cheer', 'raid', 'donation'] as const

export interface Box {
  x: number
  y: number
  width: number
  height: number
}

export interface SceneSource extends Box {
  id: string
  kind: SourceKind
  name: string
  visible: boolean
  /** A locked source cannot be selected or moved from the preview. */
  locked: boolean
  /** 0-1. */
  opacity: number
  /**
   * Chromium's id for a captured display or window. Window ids do not survive
   * a restart of the captured application, so `captureName` is kept alongside
   * to find the same window again.
   */
  captureId?: string
  captureName?: string
  /** How a game capture chooses its window. */
  gameMode?: GameMode
  /** Camera or microphone device id. Empty = the system default. */
  deviceId?: string
  /** Camera resolution as "1920x1080". Empty = whatever the device prefers. */
  resolution?: string
  /** Camera frame rate. 0 = the canvas frame rate. */
  cameraFps?: number
  /** Mirror the picture left-to-right / top-to-bottom. */
  flipH?: boolean
  flipV?: boolean

  /** Absolute path of an image, media or text file. */
  path?: string
  /** Slide show images, in order. */
  paths?: string[]
  /** Time each slide is shown, ms. */
  slideMs?: number
  transition?: 'cut' | 'fade'
  transitionMs?: number
  loop?: boolean
  shuffle?: boolean
  /** Media file: start again from the beginning when its scene is shown. */
  restartOnActivate?: boolean
  /** Playback speed, 1 = normal. */
  speed?: number
  /** 0-1, for anything that makes sound. */
  volume?: number
  muted?: boolean
  /** The rest of a media file's strip on the mixer. See `AudioFx`. */
  mono?: boolean
  balance?: number
  delayMs?: number
  monitor?: AudioMonitor

  /** Played when the source is shown or its scene goes on air, and when it is hidden. */
  enter?: AnimationKind
  exit?: AnimationKind
  /** Length of either, ms. */
  animMs?: number

  /**
   * Alert box: what an alert says. `{name}`, `{detail}`, `{amount}`,
   * `{message}` and `{platform}` are filled in; a line left empty is dropped.
   */
  template?: string
  /** Alert box: the colour of the line carrying the name. */
  accentColor?: string
  /** Alert box: whether its image sits above the text or behind it. */
  imagePlace?: 'above' | 'behind'
  /** Alert box: a sound played as each alert appears. */
  soundPath?: string

  /** The folder this source sits in. */
  groupId?: string
  /** Folder: its sources are folded away in the list. */
  collapsed?: boolean

  text?: string
  /** Text reads its content from `path` instead of `text`. */
  fromFile?: boolean
  /** Text colour, or the fill of a colour block. */
  color?: string
  fontFamily?: string
  bold?: boolean
  italic?: boolean
  align?: TextAlign
  uppercase?: boolean
  /** Fade the text from `color` at the top to `color2` at the bottom. */
  gradient?: boolean
  color2?: string
  background?: boolean
  backgroundColor?: string
  /** 0-1. */
  backgroundOpacity?: number
  /** Outline thickness as a percentage of the text height. 0 = none. */
  outline?: number
  outlineColor?: string

  url?: string
  /** The size the page is laid out at, before it is scaled into its box. */
  pageWidth?: number
  pageHeight?: number
  pageFps?: number
  /** CSS injected into the page, as OBS does to make its background clear. */
  css?: string

  /** The scene a scene source shows. */
  sceneId?: string

  /** Text height for chat and event widgets, canvas px. */
  fontSize?: number
  /** Seconds a chat line or event stays on screen. 0 = until pushed off. */
  fadeAfter?: number
  /** Show the platform name beside each line. */
  showPlatform?: boolean
  /** Seconds an alert stays up. */
  duration?: number
  /** Which activity kinds an alert box announces. */
  alertKinds?: string[]
  labelKind?: LabelKind
  /** Text placed before a viewer count or stream label. */
  prefix?: string
}

export const DEFAULT_BROWSER_CSS =
  'body { background-color: rgba(0, 0, 0, 0); margin: 0px auto; overflow: hidden; }'

const TEXT_STYLE: Partial<SceneSource> = {
  color: '#ffffff',
  fontFamily: 'Segoe UI',
  bold: true,
  italic: false,
  align: 'left',
  uppercase: false,
  gradient: false,
  color2: '#7c5cff',
  background: false,
  backgroundColor: '#000000',
  backgroundOpacity: 0.6,
  outline: 0,
  outlineColor: '#000000'
}

export const DEFAULT_ALERT_TEMPLATE = '{name}\n{detail} {amount}\n{message}'

/** What every source has whatever its kind. */
export const COMMON_DEFAULTS: Partial<SceneSource> = { enter: 'none', exit: 'none', animMs: 400 }

/**
 * What each kind starts with, and what a saved source is topped up with when a
 * setting is added later - so the compositor never meets an undefined option.
 */
export const SOURCE_DEFAULTS: Record<SourceKind, Partial<SceneSource>> = {
  display: {},
  window: {},
  game: { gameMode: 'auto' },
  camera: { deviceId: '', resolution: '', cameraFps: 0, flipH: false, flipV: false },
  image: { path: '', flipH: false, flipV: false },
  slideshow: {
    paths: [],
    slideMs: 5000,
    transition: 'fade',
    transitionMs: 700,
    loop: true,
    shuffle: false
  },
  media: {
    path: '',
    loop: true,
    restartOnActivate: true,
    speed: 1,
    volume: 1,
    muted: false,
    mono: false,
    balance: 0,
    delayMs: 0,
    monitor: 'off',
    flipH: false,
    flipV: false
  },
  text: { ...TEXT_STYLE, text: 'Your text here', fromFile: false, path: '' },
  color: { color: '#7c5cff' },
  browser: {
    url: '',
    pageWidth: 1280,
    pageHeight: 720,
    pageFps: 30,
    css: DEFAULT_BROWSER_CSS,
    muted: false
  },
  scene: { sceneId: '' },
  folder: { collapsed: false },
  chat: {
    ...TEXT_STYLE,
    bold: false,
    fontSize: 34,
    fadeAfter: 0,
    showPlatform: true,
    background: true,
    backgroundOpacity: 0.45
  },
  events: {
    ...TEXT_STYLE,
    bold: false,
    fontSize: 34,
    fadeAfter: 0,
    showPlatform: true,
    background: true,
    backgroundOpacity: 0.45
  },
  alert: {
    ...TEXT_STYLE,
    align: 'center',
    duration: 6,
    alertKinds: [...ALERT_KINDS],
    template: DEFAULT_ALERT_TEMPLATE,
    accentColor: '#7c5cff',
    enter: 'pop',
    exit: 'fade',
    animMs: 350,
    path: '',
    imagePlace: 'above',
    soundPath: '',
    volume: 1,
    monitor: 'off'
  },
  viewers: { ...TEXT_STYLE, prefix: 'Viewers: ' },
  label: { ...TEXT_STYLE, labelKind: 'uptime', prefix: '' }
}

export interface Scene {
  id: string
  name: string
  /** Bottom-most first, which is the order they are painted in. */
  sources: SceneSource[]
}

export type AudioMonitor = 'off' | 'monitor' | 'both'

/** The shaping every strip on the mixer has, whatever feeds it. */
export interface AudioFx {
  /** 0-1. */
  volume: number
  muted: boolean
  /** Fold both channels into one, for a microphone wired to one side. */
  mono: boolean
  /** -1 (left) to 1 (right). */
  balance: number
  /** Holds the sound back to line it up with a slower picture, ms. */
  delayMs: number
  /**
   * Whether the streamer hears it too: `monitor` plays it to them and keeps
   * it off the stream, `both` does both.
   */
  monitor: AudioMonitor
}

/**
 * One device on the mixer: an output whose sound is captured, or an input.
 * A device is on the mixer because it was activated there; removing it is
 * what deactivates it.
 */
export interface AudioChannel extends AudioFx {
  id: string
  kind: 'output' | 'input'
  name: string
  /** Empty = the system default. */
  deviceId: string
  /** The device's own name, kept to find it again should its id change. */
  deviceName: string
  /** Extra gain ahead of the fader, dB. */
  boostDb: number
  /** Inputs only: Chromium's noise suppression. */
  noiseSuppression: boolean
  /** Silences the channel while it is quieter than the threshold. */
  gate: boolean
  /** dB. */
  gateThreshold: number
  compressor: boolean
  /** dB. */
  compressorThreshold: number
  compressorRatio: number
}

export const MAX_DELAY_MS = 2000
export const MAX_BOOST_DB = 30

const DEFAULT_CHANNEL: Omit<AudioChannel, 'id' | 'kind' | 'name'> = {
  deviceId: '',
  deviceName: '',
  volume: 1,
  muted: false,
  mono: false,
  balance: 0,
  delayMs: 0,
  monitor: 'off',
  boostDb: 0,
  noiseSuppression: false,
  gate: false,
  gateThreshold: -45,
  compressor: false,
  compressorThreshold: -18,
  compressorRatio: 4
}

/** A device as the mixer offers it for activation. */
export interface AudioDevice {
  /** Empty = the system default. */
  id: string
  name: string
}

export function newAudioChannel(
  id: string,
  kind: AudioChannel['kind'],
  device: AudioDevice
): AudioChannel {
  return {
    ...DEFAULT_CHANNEL,
    id,
    kind,
    name: device.name || (kind === 'output' ? 'Desktop audio' : 'Microphone'),
    deviceId: device.id,
    deviceName: device.id ? device.name : ''
  }
}

/** The scenes being arranged in studio mode, apart from what is on air. */
export interface StudioDraft {
  scenes: Scene[]
  activeSceneId: string
}

export interface StudioConfig {
  /**
   * True when Hydracast produces the stream itself. False keeps the original
   * behaviour: wait for Streamlabs or OBS to publish into the local ingest.
   */
  enabled: boolean
  /** Canvas size, which is also the resolution sent to the destinations. */
  width: number
  height: number
  fps: number
  /** kbps. Passthrough destinations receive exactly this. */
  videoBitrate: number
  audioBitrate: number
  encoder: EncoderKind
  /** What is on air. */
  scenes: Scene[]
  activeSceneId: string
  /**
   * Studio mode: a copy of the scenes that edits go to instead, until they are
   * pushed live. Null in live mode, where every edit is on air at once.
   */
  draft: StudioDraft | null
  /** Played whenever the scene on air changes. */
  transition: SceneTransition
  audio: {
    /** Every activated device, in the order the mixer lists them. */
    channels: AudioChannel[]
  }
}

/** What the main process reports about the studio's own encoder. */
export interface StudioState {
  /** The encoder process is running and being fed frames. */
  encoding: boolean
}

/** A display or window that can be captured, as offered by the picker. */
export interface CaptureSource {
  id: string
  name: string
  kind: 'display' | 'window'
  /** PNG data URL; empty when the listing was requested without thumbnails. */
  thumbnail: string
  /** Width over height of the thing being captured. */
  aspect: number
}

/** What a browser source asks the main process to render. */
export interface BrowserSourceOptions {
  url: string
  width: number
  height: number
  fps: number
  css: string
  muted: boolean
}

/** One painted region of a page, as raw BGRA pixels. */
export interface BrowserFrame {
  key: string
  /** Size of the whole page, px. */
  width: number
  height: number
  /** The region these pixels cover. */
  x: number
  y: number
  w: number
  h: number
  data: Uint8Array
}

export const CANVAS_PRESETS: { label: string; width: number; height: number }[] = [
  { label: '1920x1080', width: 1920, height: 1080 },
  { label: '1280x720', width: 1280, height: 720 },
  { label: '2560x1440', width: 2560, height: 1440 },
  { label: '1080x1920 (vertical)', width: 1080, height: 1920 }
]

export const MIN_SOURCE_SIZE = 16

const DEFAULT_SCENE_ID = 'scene-main'

export const DEFAULT_STUDIO: StudioConfig = {
  enabled: true,
  width: 1920,
  height: 1080,
  fps: 30,
  videoBitrate: 6000,
  audioBitrate: 160,
  encoder: 'auto',
  scenes: [{ id: DEFAULT_SCENE_ID, name: 'Scene', sources: [] }],
  activeSceneId: DEFAULT_SCENE_ID,
  draft: null,
  transition: { ...DEFAULT_TRANSITION },
  audio: {
    channels: [newAudioChannel('desktop', 'output', { id: '', name: 'Desktop audio' })]
  }
}

const num = (value: unknown, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value))

/** Encoders want even dimensions; an odd canvas fails at the first frame. */
const even = (value: number): number => Math.round(value / 2) * 2

function ensureSource(raw: Partial<SceneSource>, index: number): SceneSource {
  const kind = SOURCE_KINDS.some((k) => k.kind === raw.kind) ? raw.kind! : 'color'
  return {
    ...COMMON_DEFAULTS,
    ...SOURCE_DEFAULTS[kind],
    ...raw,
    id: raw.id || `source-${index}-${Date.now().toString(36)}`,
    kind,
    name: raw.name || sourceKindLabel(kind),
    visible: raw.visible ?? true,
    locked: raw.locked ?? false,
    opacity: clamp(num(raw.opacity, 1), 0, 1),
    x: num(raw.x, 0),
    y: num(raw.y, 0),
    width: Math.max(MIN_SOURCE_SIZE, num(raw.width, 320)),
    height: Math.max(MIN_SOURCE_SIZE, num(raw.height, 180))
  }
}

function ensureChannel(raw: Partial<AudioChannel>, index: number): AudioChannel {
  const kind = raw.kind === 'input' ? 'input' : 'output'
  const base = newAudioChannel(raw.id || `channel-${index}`, kind, {
    id: typeof raw.deviceId === 'string' ? raw.deviceId : '',
    name: ''
  })
  return {
    ...base,
    ...raw,
    id: base.id,
    kind,
    name: raw.name || base.name,
    deviceId: base.deviceId,
    volume: clamp(num(raw.volume, 1), 0, 1),
    balance: clamp(num(raw.balance, 0), -1, 1),
    delayMs: clamp(num(raw.delayMs, 0), 0, MAX_DELAY_MS),
    boostDb: clamp(num(raw.boostDb, 0), 0, MAX_BOOST_DB),
    gateThreshold: clamp(num(raw.gateThreshold, base.gateThreshold), -80, 0),
    compressorThreshold: clamp(num(raw.compressorThreshold, base.compressorThreshold), -60, 0),
    compressorRatio: clamp(num(raw.compressorRatio, base.compressorRatio), 1, 20)
  }
}

/** What the mixer held before it listed devices: two fixed channels. */
interface LegacyAudio {
  desktop?: { enabled?: boolean; volume?: number; muted?: boolean }
  mic?: { enabled?: boolean; volume?: number; muted?: boolean; deviceId?: string }
}

/** A scene source of a kind that has since moved to the mixer. */
interface LegacyAudioSource {
  id?: string
  kind?: string
  name?: string
  deviceId?: string
  volume?: number
  muted?: boolean
}

const isLegacyAudio = (source: { kind?: string }): boolean =>
  source.kind === 'audio-input' || source.kind === 'audio-output'

const levelOf = (raw: { volume?: number; muted?: boolean } | undefined): Partial<AudioChannel> => ({
  volume: num(raw?.volume, 1),
  muted: !!raw?.muted
})

/**
 * Brings the mixer up to date. Audio used to be two fixed channels plus audio
 * sources placed in scenes; both become channels here, so nothing that was
 * audible falls silent.
 */
function ensureChannels(
  raw: (Partial<StudioConfig['audio']> & LegacyAudio) | undefined,
  lifted: LegacyAudioSource[]
): AudioChannel[] {
  let channels: Partial<AudioChannel>[]
  if (Array.isArray(raw?.channels)) {
    channels = raw!.channels.filter((c) => c && typeof c === 'object')
  } else if (raw) {
    channels = []
    if (raw.desktop?.enabled !== false) {
      channels.push({ id: 'desktop', kind: 'output', name: 'Desktop audio', ...levelOf(raw.desktop) })
    }
    if (raw.mic?.enabled) {
      channels.push({
        id: 'mic',
        kind: 'input',
        name: 'Microphone',
        deviceId: raw.mic.deviceId ?? '',
        ...levelOf(raw.mic)
      })
    }
  } else {
    channels = [...DEFAULT_STUDIO.audio.channels]
  }

  for (const source of lifted) {
    const kind = source.kind === 'audio-input' ? 'input' : 'output'
    const deviceId = kind === 'input' ? (source.deviceId ?? '') : ''
    const taken = channels.some(
      (c) => (c.kind ?? 'output') === kind && (c.deviceId ?? '') === deviceId
    )
    if (taken) continue
    channels.push({ id: source.id, kind, name: source.name, deviceId, ...levelOf(source) })
  }

  const seen = new Set<string>()
  return channels
    .map(ensureChannel)
    .filter((c) => (seen.has(c.id) ? false : (seen.add(c.id), true)))
}

function ensureScenes(raw: unknown): Scene[] {
  return (Array.isArray(raw) ? (raw as Partial<Scene>[]) : [])
    .filter((s) => s && typeof s === 'object')
    .map((s, i) =>
      tidyScene({
        id: s.id || `scene-${i}-${Date.now().toString(36)}`,
        name: s.name || `Scene ${i + 1}`,
        sources: (Array.isArray(s.sources) ? s.sources : [])
          .filter((source) => source && !isLegacyAudio(source))
          .map(ensureSource)
      })
    )
}

/**
 * Fills in whatever a saved studio is missing.
 *
 * Additive, like every other migration here: scenes and sources the user built
 * are never dropped or rearranged. `enabledDefault` is what `enabled` becomes
 * when the file predates the studio - false for an existing install, so a
 * working Streamlabs setup is not switched out from under its owner.
 */
export function ensureStudio(
  raw: Partial<StudioConfig> | undefined,
  enabledDefault: boolean
): StudioConfig {
  const base = DEFAULT_STUDIO
  const scenes = ensureScenes(raw?.scenes)
  if (!scenes.length) scenes.push({ id: DEFAULT_SCENE_ID, name: 'Scene', sources: [] })

  const lifted = (Array.isArray(raw?.scenes) ? raw!.scenes : []).flatMap((s) =>
    (Array.isArray(s?.sources) ? (s.sources as LegacyAudioSource[]) : []).filter(
      (source) => source && isLegacyAudio(source)
    )
  )

  const draftScenes = raw?.draft ? ensureScenes(raw.draft.scenes) : []
  const draft: StudioDraft | null = draftScenes.length
    ? {
        scenes: draftScenes,
        activeSceneId: draftScenes.some((s) => s.id === raw!.draft!.activeSceneId)
          ? raw!.draft!.activeSceneId
          : draftScenes[0].id
      }
    : null

  return {
    enabled: raw?.enabled ?? enabledDefault,
    width: even(clamp(num(raw?.width, base.width), 160, 3840)),
    height: even(clamp(num(raw?.height, base.height), 90, 3840)),
    fps: clamp(Math.round(num(raw?.fps, base.fps)), 1, 60),
    videoBitrate: clamp(Math.round(num(raw?.videoBitrate, base.videoBitrate)), 300, 51000),
    audioBitrate: clamp(Math.round(num(raw?.audioBitrate, base.audioBitrate)), 32, 320),
    encoder: raw?.encoder ?? base.encoder,
    scenes,
    activeSceneId: scenes.some((s) => s.id === raw?.activeSceneId)
      ? raw!.activeSceneId!
      : scenes[0].id,
    draft,
    transition: ensureTransition(raw?.transition),
    audio: { channels: ensureChannels(raw?.audio, lifted) }
  }
}

export function ensureTransition(raw: Partial<SceneTransition> | undefined): SceneTransition {
  const base = DEFAULT_TRANSITION
  return {
    kind: TRANSITIONS.some((t) => t.value === raw?.kind) ? raw!.kind! : base.kind,
    durationMs: clamp(Math.round(num(raw?.durationMs, base.durationMs)), 50, MAX_TRANSITION_MS),
    path: typeof raw?.path === 'string' ? raw.path : '',
    cutMs: clamp(Math.round(num(raw?.cutMs, base.cutMs)), 0, 60000)
  }
}

/** Fills a set of scenes in on its own, for scenes arriving from a pack. */
export function ensureSceneList(raw: unknown): Scene[] {
  return ensureScenes(raw)
}

/* ------------------------------------------------------------ animation ---*/

const easeOut = (t: number): number => 1 - Math.pow(1 - t, 3)
/** Overshoots a little before settling, which is what makes a pop a pop. */
const easeOutBack = (t: number): number => 1 + 2.70158 * Math.pow(t - 1, 3) + 1.70158 * Math.pow(t - 1, 2)

/** How a source is drawn part-way through an animation. */
export interface AnimationFrame {
  /** Multiplies the source's opacity. */
  alpha: number
  /** Canvas px the source is moved by. */
  dx: number
  dy: number
  /** About the centre of its box. */
  scale: number
}

/**
 * The frame of an animation at `t`, 0 at its start and 1 at its end. Entering
 * ends at rest; leaving starts there and carries on the same way, so a source
 * that slid in from the right slides out to the left.
 */
export function animationFrame(
  kind: AnimationKind | undefined,
  t: number,
  box: Pick<Box, 'width' | 'height'>,
  leaving: boolean
): AnimationFrame {
  const p = clamp(leaving ? 1 - t : t, 0, 1)
  const rest = { alpha: 1, dx: 0, dy: 0, scale: 1 }
  if (!kind || kind === 'none') return rest
  const e = easeOut(p)
  const away = (1 - e) * (leaving ? -1 : 1)
  switch (kind) {
    case 'fade':
      return { ...rest, alpha: e }
    case 'slide-left':
      return { ...rest, alpha: e, dx: away * box.width }
    case 'slide-right':
      return { ...rest, alpha: e, dx: -away * box.width }
    case 'slide-up':
      return { ...rest, alpha: e, dy: away * box.height }
    case 'slide-down':
      return { ...rest, alpha: e, dy: -away * box.height }
    case 'zoom':
      return { ...rest, alpha: e, scale: 0.6 + 0.4 * e }
    case 'pop':
      return { ...rest, alpha: Math.min(1, p * 3), scale: leaving ? 0.6 + 0.4 * e : Math.max(0.01, easeOutBack(p)) }
    default:
      return rest
  }
}

/* --------------------------------------------------------------- alerts ---*/

/** What goes into an alert, which is the part of an activity event it uses. */
export interface AlertContent {
  actor: string
  detail: string
  amountLabel?: string
  message?: string
  platform?: string
}

/**
 * Writes an alert from its template. A line whose tokens all came up empty is
 * dropped, so "{message}" on a line of its own costs nothing when there is no
 * message. `accent` lists the lines that carry the name.
 */
export function formatAlert(
  template: string | undefined,
  event: AlertContent
): { text: string; accent: number[] } {
  const message = event.message ?? ''
  const values: Record<string, string> = {
    name: event.actor,
    detail: event.detail,
    amount: event.amountLabel ?? '',
    message: message.length > 70 ? `${message.slice(0, 67)}...` : message,
    platform: event.platform ?? ''
  }
  const lines: string[] = []
  const accent: number[] = []
  for (const raw of (template?.trim() ? template : DEFAULT_ALERT_TEMPLATE).split('\n')) {
    const line = raw
      .replace(/\{(\w+)\}/g, (whole, token: string) => values[token.toLowerCase()] ?? whole)
      .replace(/\s+/g, ' ')
      .trim()
    if (!line) continue
    if (/\{name\}/i.test(raw)) accent.push(lines.length)
    lines.push(line)
  }
  return { text: lines.join('\n'), accent }
}

/* ----------------------------------------------------------- studio mode ---
 * In studio mode the editor works on `draft` while `scenes` stays on air. The
 * editing functions below know nothing of this: they are handed the studio as
 * the editor sees it, and the result is folded back into the real one.
 */

/** The studio as the editor sees it: the draft's scenes while there is one. */
export function editedStudio(studio: StudioConfig): StudioConfig {
  return studio.draft
    ? { ...studio, scenes: studio.draft.scenes, activeSceneId: studio.draft.activeSceneId }
    : studio
}

/** Folds an edit of `editedStudio` back in, leaving what is on air alone. */
export function commitEdit(studio: StudioConfig, edited: StudioConfig): StudioConfig {
  if (!studio.draft) return edited
  return {
    ...edited,
    scenes: studio.scenes,
    activeSceneId: studio.activeSceneId,
    draft: { scenes: edited.scenes, activeSceneId: edited.activeSceneId }
  }
}

/** Starts studio mode, or throws away what has been arranged in it. */
export function resetDraft(studio: StudioConfig): StudioConfig {
  return { ...studio, draft: { scenes: studio.scenes, activeSceneId: studio.activeSceneId } }
}

/** Puts the draft on air. Studio mode carries on from what is now live. */
export function pushDraft(studio: StudioConfig): StudioConfig {
  if (!studio.draft) return studio
  return { ...studio, scenes: studio.draft.scenes, activeSceneId: studio.draft.activeSceneId }
}

/** Back to live mode. Anything not pushed is dropped. */
export function leaveStudioMode(studio: StudioConfig): StudioConfig {
  return studio.draft ? { ...studio, draft: null } : studio
}

/** True when studio mode holds something that has not been pushed. */
export function isDraftDirty(studio: StudioConfig): boolean {
  const draft = studio.draft
  if (!draft) return false
  if (draft.activeSceneId !== studio.activeSceneId) return true
  return draft.scenes !== studio.scenes && JSON.stringify(draft.scenes) !== JSON.stringify(studio.scenes)
}

/**
 * Patches a source wherever it appears, on air and in the draft alike. For
 * what the mixer sets: a fader moved on a live source must not be undone by
 * the next push.
 */
export function patchSourceEverywhere(
  studio: StudioConfig,
  sourceId: string,
  patch: Partial<SceneSource>
): StudioConfig {
  const inScenes = (scenes: Scene[]): Scene[] =>
    scenes.map((scene) =>
      scene.sources.some((s) => s.id === sourceId)
        ? {
            ...scene,
            sources: scene.sources.map((s) => (s.id === sourceId ? { ...s, ...patch, id: s.id } : s))
          }
        : scene
    )
  return {
    ...studio,
    scenes: inScenes(studio.scenes),
    draft: studio.draft ? { ...studio.draft, scenes: inScenes(studio.draft.scenes) } : null
  }
}

/* --------------------------------------------------------------- folders ---
 * A folder is an entry in the source list like any other, and what is in it
 * points back at it through `groupId`. The list stays one flat stack, which is
 * what the painter wants; the only rule is that a folder's sources sit
 * directly behind it, so the stack and the tree in the panel always agree.
 */

/** Front-most first, the way the panel lists them. */
const toRows = (scene: Scene): SceneSource[] => [...scene.sources].reverse()

const inGroup = (source: SceneSource, groupId: string | null): SceneSource => {
  if ((source.groupId ?? null) === groupId) return source
  const { groupId: _was, ...rest } = source
  return groupId ? { ...rest, groupId } : rest
}

/**
 * Restores the folder rule: every source in a folder directly behind it, no
 * folder inside another, and nothing pointing at a folder that is gone.
 */
export function tidyScene(scene: Scene): Scene {
  if (!scene.sources.some((s) => s.groupId !== undefined)) return scene
  const rows = toRows(scene)
  const folders = new Set(rows.filter((s) => s.kind === 'folder').map((s) => s.id))
  const out: SceneSource[] = []
  for (const row of rows) {
    if (row.kind === 'folder') {
      out.push(inGroup(row, null))
      out.push(...rows.filter((s) => s.kind !== 'folder' && s.groupId === row.id))
    } else if (!row.groupId || !folders.has(row.groupId)) {
      out.push(inGroup(row, null))
    }
  }
  if (out.every((s, i) => s === rows[i])) return scene
  return { ...scene, sources: out.reverse() }
}

function moveInScene(
  scene: Scene,
  sourceId: string,
  beforeId: string | null,
  groupId: string | null
): Scene {
  const rows = toRows(scene)
  const moving = rows.find((s) => s.id === sourceId)
  if (!moving) return scene
  const isFolder = moving.kind === 'folder'
  // A folder travels with everything in it.
  const block = isFolder ? rows.filter((s) => s === moving || s.groupId === moving.id) : [moving]
  if (beforeId && block.some((s) => s.id === beforeId)) return scene
  const rest = rows.filter((s) => !block.includes(s))

  const group =
    !isFolder && groupId && rest.some((s) => s.id === groupId && s.kind === 'folder') ? groupId : null
  let at = beforeId ? rest.findIndex((s) => s.id === beforeId) : rest.length
  if (at < 0) at = rest.length
  // Dropped among another folder's sources, a folder lands just behind them.
  if (isFolder) while (at < rest.length && rest[at].groupId) at++

  rest.splice(at, 0, ...block.map((s) => (s === moving ? inGroup(s, group) : s)))
  const next = tidyScene({ ...scene, sources: rest.reverse() })
  const same =
    next.sources.length === scene.sources.length &&
    next.sources.every((s, i) => s === scene.sources[i])
  return same ? scene : next
}

/**
 * Moves a source to sit in front of `beforeId` - or to the very back when that
 * is null - and into the folder `groupId`, or out of any folder when null.
 */
export function moveSource(
  studio: StudioConfig,
  sceneId: string,
  sourceId: string,
  beforeId: string | null,
  groupId: string | null
): StudioConfig {
  return mapScene(studio, sceneId, (scene) => moveInScene(scene, sourceId, beforeId, groupId))
}

/** Where a source dragged over a row of the list would land. */
export type DropPlace = 'above' | 'below' | 'into'

/**
 * Drops a dragged source on another row of the list: in front of it, behind
 * it, or - for a folder - inside it. "Behind" a folder means behind everything
 * in it, and behind the last source of a folder stays in that folder.
 */
export function dropSource(
  studio: StudioConfig,
  sceneId: string,
  sourceId: string,
  targetId: string,
  place: DropPlace
): StudioConfig {
  const scene = studio.scenes.find((s) => s.id === sceneId)
  if (!scene || sourceId === targetId) return studio
  const rows = toRows(scene)
  const moving = rows.find((s) => s.id === sourceId)
  // What is left once the dragged source - and a folder's contents - is lifted out.
  const rest = rows.filter((s) => s !== moving && (moving?.kind !== 'folder' || s.groupId !== sourceId))
  const at = rest.findIndex((s) => s.id === targetId)
  if (!moving || at < 0) return studio
  const target = rest[at]

  if (place === 'above') {
    return moveSource(studio, sceneId, sourceId, targetId, target.groupId ?? null)
  }
  if (target.kind === 'folder') {
    let end = at + 1
    while (end < rest.length && rest[end].groupId === targetId) end++
    return place === 'into'
      ? moveSource(studio, sceneId, sourceId, rest[at + 1]?.id ?? null, targetId)
      : moveSource(studio, sceneId, sourceId, rest[end]?.id ?? null, null)
  }
  return moveSource(studio, sceneId, sourceId, rest[at + 1]?.id ?? null, target.groupId ?? null)
}

const painted = new WeakMap<Scene, SceneSource[]>()

/**
 * A scene's sources as they are painted: folders left out, and whatever a
 * folder hides or locks applied to the sources inside it.
 */
export function paintedSources(scene: Scene): SceneSource[] {
  const cached = painted.get(scene)
  if (cached) return cached
  const folders = new Map(scene.sources.filter((s) => s.kind === 'folder').map((f) => [f.id, f]))
  const out = scene.sources
    .filter((s) => s.kind !== 'folder')
    .map((s) => {
      const folder = s.groupId ? folders.get(s.groupId) : undefined
      if (!folder || (folder.visible && !folder.locked)) return s
      return { ...s, visible: s.visible && folder.visible, locked: s.locked || folder.locked }
    })
  painted.set(scene, out)
  return out
}

export function activeScene(studio: StudioConfig): Scene {
  return studio.scenes.find((s) => s.id === studio.activeSceneId) ?? studio.scenes[0]
}

/** Makes `name` unique among `taken` by suffixing, never by rejecting. */
export function uniqueName(name: string, taken: string[], fallback = 'Item'): string {
  const trimmed = name.trim() || fallback
  const used = new Set(taken.map((t) => t.trim().toLowerCase()))
  if (!used.has(trimmed.toLowerCase())) return trimmed
  for (let n = 2; ; n++) {
    const candidate = `${trimmed} ${n}`
    if (!used.has(candidate.toLowerCase())) return candidate
  }
}

/* ---------------------------------------------------------------- edits ---
 * Each returns a fresh config and leaves its argument alone, so a caller can
 * hold the previous value for an optimistic update.
 */

function mapScene(studio: StudioConfig, sceneId: string, fn: (scene: Scene) => Scene): StudioConfig {
  return { ...studio, scenes: studio.scenes.map((s) => (s.id === sceneId ? fn(s) : s)) }
}

export function addScene(studio: StudioConfig, id: string, name: string): StudioConfig {
  const scene: Scene = {
    id,
    name: uniqueName(
      name,
      studio.scenes.map((s) => s.name),
      'Scene'
    ),
    sources: []
  }
  return { ...studio, scenes: [...studio.scenes, scene], activeSceneId: id }
}

export function renameScene(studio: StudioConfig, id: string, name: string): StudioConfig {
  const others = studio.scenes.filter((s) => s.id !== id).map((s) => s.name)
  return mapScene(studio, id, (s) => ({ ...s, name: uniqueName(name, others, 'Scene') }))
}

/** The last scene is never removable: there must always be something to show. */
export function removeScene(studio: StudioConfig, id: string): StudioConfig {
  if (studio.scenes.length <= 1) return studio
  const at = studio.scenes.findIndex((s) => s.id === id)
  if (at < 0) return studio
  const scenes = studio.scenes.filter((s) => s.id !== id)
  const activeSceneId =
    studio.activeSceneId === id ? scenes[Math.min(at, scenes.length - 1)].id : studio.activeSceneId
  return { ...studio, scenes, activeSceneId }
}

/** Adds a source on top of everything already in the scene. */
export function addSource(studio: StudioConfig, sceneId: string, source: SceneSource): StudioConfig {
  return mapScene(studio, sceneId, (scene) => ({
    ...scene,
    sources: [
      ...scene.sources,
      {
        ...source,
        name: uniqueName(
          source.name,
          scene.sources.map((s) => s.name),
          sourceKindLabel(source.kind)
        )
      }
    ]
  }))
}

export function patchSource(
  studio: StudioConfig,
  sceneId: string,
  sourceId: string,
  patch: Partial<SceneSource>
): StudioConfig {
  return mapScene(studio, sceneId, (scene) => ({
    ...scene,
    sources: scene.sources.map((s) => (s.id === sourceId ? { ...s, ...patch, id: s.id } : s))
  }))
}

/** Removing a folder keeps what was in it, loose in the scene. */
export function removeSource(studio: StudioConfig, sceneId: string, sourceId: string): StudioConfig {
  return mapScene(studio, sceneId, (scene) =>
    tidyScene({ ...scene, sources: scene.sources.filter((s) => s.id !== sourceId) })
  )
}

/**
 * Moves a source one step towards the front (+1) or the back (-1) among its
 * neighbours: the other sources of its folder, or - for a loose source or a
 * folder - the other loose sources and folders, each folder counting as one.
 */
export function reorderSource(
  studio: StudioConfig,
  sceneId: string,
  sourceId: string,
  delta: -1 | 1
): StudioConfig {
  return mapScene(studio, sceneId, (scene) => {
    const rows = toRows(scene)
    const moving = rows.find((s) => s.id === sourceId)
    if (!moving) return scene
    const group = moving.groupId ?? null
    const siblings = rows.filter((s) => (s.groupId ?? null) === group)
    const to = siblings.indexOf(moving) - delta
    if (to < 0 || to >= siblings.length) return scene
    const before = delta > 0 ? siblings[to] : siblings[to + 1]
    return moveInScene(scene, sourceId, before?.id ?? null, group)
  })
}

/* ------------------------------------------------------------- geometry ---*/

/**
 * Where content of a given natural size is painted inside a source's box:
 * as large as fits, centred, never stretched. A window that changes shape
 * therefore letterboxes inside its box instead of distorting.
 */
export function containRect(box: Box, naturalWidth: number, naturalHeight: number): Box {
  if (naturalWidth <= 0 || naturalHeight <= 0) return { ...box }
  const scale = Math.min(box.width / naturalWidth, box.height / naturalHeight)
  const width = naturalWidth * scale
  const height = naturalHeight * scale
  return {
    x: box.x + (box.width - width) / 2,
    y: box.y + (box.height - height) / 2,
    width,
    height
  }
}

/** The largest centred box of a given aspect that fits the canvas. */
export function fitToCanvas(aspect: number, canvasWidth: number, canvasHeight: number): Box {
  const safe = aspect > 0 && Number.isFinite(aspect) ? aspect : canvasWidth / canvasHeight
  const rect = containRect({ x: 0, y: 0, width: canvasWidth, height: canvasHeight }, safe, 1)
  return {
    x: Math.round(rect.x),
    y: Math.round(rect.y),
    width: Math.round(rect.width),
    height: Math.round(rect.height)
  }
}

/** True when the box already has the content's shape, to within a pixel. */
export function hugsContent(box: Box, naturalWidth: number, naturalHeight: number): boolean {
  const fit = containRect(box, naturalWidth, naturalHeight)
  return Math.abs(fit.width - box.width) < 1.5 && Math.abs(fit.height - box.height) < 1.5
}

/** The front-most visible, unlocked source under a canvas point. */
export function hitTest(scene: Scene, x: number, y: number): SceneSource | null {
  const sources = paintedSources(scene)
  for (let i = sources.length - 1; i >= 0; i--) {
    const s = sources[i]
    if (!s.visible || s.locked) continue
    if (x >= s.x && x <= s.x + s.width && y >= s.y && y <= s.y + s.height) return s
  }
  return null
}

export type ResizeHandle = 'nw' | 'ne' | 'sw' | 'se'

/**
 * Drags one corner of a box to a canvas point, holding the opposite corner
 * still. With `keepAspect` the box keeps its shape and follows whichever axis
 * the pointer has travelled further along.
 */
export function resizeBox(
  box: Box,
  handle: ResizeHandle,
  pointerX: number,
  pointerY: number,
  keepAspect: boolean
): Box {
  const west = handle === 'nw' || handle === 'sw'
  const north = handle === 'nw' || handle === 'ne'
  const anchorX = west ? box.x + box.width : box.x
  const anchorY = north ? box.y + box.height : box.y

  let width = Math.max(MIN_SOURCE_SIZE, west ? anchorX - pointerX : pointerX - anchorX)
  let height = Math.max(MIN_SOURCE_SIZE, north ? anchorY - pointerY : pointerY - anchorY)

  if (keepAspect && box.width > 0 && box.height > 0) {
    const scale = Math.max(width / box.width, height / box.height)
    width = Math.max(MIN_SOURCE_SIZE, box.width * scale)
    height = Math.max(MIN_SOURCE_SIZE, box.height * scale)
  }

  return {
    x: west ? anchorX - width : anchorX,
    y: north ? anchorY - height : anchorY,
    width,
    height
  }
}

/**
 * Pulls a moved box onto the canvas edges and centre lines when it comes
 * within `threshold` canvas pixels of one, which is what makes lining a webcam
 * up with a corner possible without typing coordinates.
 */
export function snapMove(box: Box, canvasWidth: number, canvasHeight: number, threshold: number): Box {
  const snapAxis = (start: number, size: number, extent: number): number => {
    const candidates = [
      { at: start, to: 0 },
      { at: start + size, to: extent },
      { at: start + size / 2, to: extent / 2 }
    ]
    let best = start
    let bestDistance = threshold
    for (const c of candidates) {
      const distance = Math.abs(c.at - c.to)
      if (distance <= bestDistance) {
        bestDistance = distance
        best = start + (c.to - c.at)
      }
    }
    return best
  }
  return {
    ...box,
    x: snapAxis(box.x, box.width, canvasWidth),
    y: snapAxis(box.y, box.height, canvasHeight)
  }
}

/**
 * The key under which a source's capture, device, file or page is opened.
 *
 * Two sources with the same key share one resource, so the same window in two
 * places is captured once. The key holds only the settings that need the
 * resource reopened; volume, looping and the like are applied to it live.
 */
export function resourceKey(source: SceneSource): string | null {
  switch (source.kind) {
    case 'display':
    case 'window':
      return `${source.kind}:${source.captureId ?? ''}:${source.captureName ?? ''}`
    case 'game':
      return source.gameMode === 'window'
        ? `window:${source.captureId ?? ''}:${source.captureName ?? ''}`
        : `game:${source.gameMode ?? 'auto'}`
    case 'camera':
      return `camera:${source.deviceId ?? ''}:${source.resolution ?? ''}:${source.cameraFps ?? 0}`
    case 'image':
      return source.path ? `image:${source.path}` : null
    case 'slideshow':
      return source.paths?.length ? `slides:${source.paths.join('|')}` : null
    case 'media':
      // Per source rather than per file: each has its own playhead and volume.
      return source.path ? `media:${source.id}:${source.path}` : null
    case 'alert':
      // The picture or video shown with each alert.
      return source.path ? `alert:${source.id}:${source.path}` : null
    case 'browser':
      return source.url
        ? `browser:${source.id}:${source.url}:${source.pageWidth}x${source.pageHeight}@${source.pageFps}:${source.css ?? ''}`
        : null
    default:
      return null
  }
}

/**
 * Every source that has to be live for a scene to be shown: its own, plus
 * those of any scene nested inside it. A scene nested within itself, directly
 * or through another, is followed once and then ignored.
 */
export function sourcesInUse(studio: StudioConfig, scene: Scene, seen: string[] = []): SceneSource[] {
  if (seen.includes(scene.id)) return []
  const trail = [...seen, scene.id]
  const out: SceneSource[] = []
  for (const source of paintedSources(scene)) {
    out.push(source)
    if (source.kind !== 'scene') continue
    const nested = studio.scenes.find((s) => s.id === source.sceneId)
    if (nested) out.push(...sourcesInUse(studio, nested, trail))
  }
  return out
}

/**
 * Finds a saved capture among what is capturable right now.
 *
 * The id is tried first, then the exact title. A window whose title has since
 * changed - most do, because the title carries the open document - is matched
 * on the application part after the last dash, so "notes.txt - Notepad" still
 * finds "todo.txt - Notepad".
 */
export function matchCapture(
  wanted: { kind: 'display' | 'window'; captureId?: string; captureName?: string },
  available: CaptureSource[]
): CaptureSource | null {
  const pool = available.filter((s) => s.kind === wanted.kind)
  const byId = pool.find((s) => s.id === wanted.captureId)
  const name = wanted.captureName
  if (wanted.kind === 'display' || !name) {
    return byId ?? pool.find((s) => !!name && s.name === name) ?? null
  }
  if (byId && byId.name === name) return byId
  const exact = pool.find((s) => s.name === name)
  if (exact) return exact

  const dash = /\s[-–—]\s/
  const appOf = (title: string): string => {
    const parts = title.split(dash)
    return parts[parts.length - 1].trim().toLowerCase()
  }
  // Without an application part there is nothing safe to match on. Windows
  // recycles window ids, so trusting the id alone could put an unrelated
  // window on stream; showing nothing is the better failure.
  if (!dash.test(name)) return null
  const app = appOf(name)
  if (byId && dash.test(byId.name) && appOf(byId.name) === app) return byId
  return pool.find((s) => dash.test(s.name) && appOf(s.name) === app) ?? null
}

/**
 * Changes the canvas size, carrying every source along with it.
 *
 * Sources scale by one factor on both axes and are re-centred, so going from
 * 1080p to 720p shrinks a layout intact and going from landscape to vertical
 * letterboxes it rather than squashing a webcam into a sliver.
 */
export function rescaleStudio(studio: StudioConfig, width: number, height: number): StudioConfig {
  if (width === studio.width && height === studio.height) return studio
  const scale = Math.min(width / studio.width, height / studio.height)
  const offsetX = (width - studio.width * scale) / 2
  const offsetY = (height - studio.height * scale) / 2
  const rescale = (scenes: Scene[]): Scene[] =>
    scenes.map((scene) => ({
      ...scene,
      sources: scene.sources.map((s) => ({
        ...s,
        x: Math.round(s.x * scale + offsetX),
        y: Math.round(s.y * scale + offsetY),
        width: Math.max(MIN_SOURCE_SIZE, Math.round(s.width * scale)),
        height: Math.max(MIN_SOURCE_SIZE, Math.round(s.height * scale))
      }))
    }))
  return {
    ...studio,
    width,
    height,
    scenes: rescale(studio.scenes),
    draft: studio.draft ? { ...studio.draft, scenes: rescale(studio.draft.scenes) } : null
  }
}
