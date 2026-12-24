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
import type { SourceFilter } from './filters'
import { ensureFilters } from './filters'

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
export function hugsItsContent(source: Pick<SceneSource, 'kind' | 'fromFile' | 'stretch'>): boolean {
  // Stretched, the content takes the box's shape instead of the other way round.
  if (source.stretch) return false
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

export type BlendMode =
  | 'normal'
  | 'add'
  | 'screen'
  | 'multiply'
  | 'overlay'
  | 'lighten'
  | 'darken'
  | 'difference'

export const BLEND_MODES: { value: BlendMode; label: string }[] = [
  { value: 'normal', label: 'Normal' },
  { value: 'add', label: 'Add' },
  { value: 'screen', label: 'Screen' },
  { value: 'multiply', label: 'Multiply' },
  { value: 'overlay', label: 'Overlay' },
  { value: 'lighten', label: 'Lighten' },
  { value: 'darken', label: 'Darken' },
  { value: 'difference', label: 'Difference' }
]

export interface ImportFit {
  /** Where the content's top-left corner was put, canvas px. */
  x: number
  y: number
  scaleX: number
  scaleY: number
  /** Cut off each side, in the content's own pixels. */
  cropLeft: number
  cropTop: number
  cropRight: number
  cropBottom: number
  /** Text only: the height it should have; its width follows its words. */
  textHeight?: number
}

/** The most of its content a source can have cropped away, per axis. */
export const MAX_CROP = 0.95

/** Whether a kind is a picture that can be cropped, rather than something drawn to fit. */
export function canCrop(kind: SourceKind): boolean {
  switch (kind) {
    case 'display':
    case 'window':
    case 'game':
    case 'camera':
    case 'image':
    case 'slideshow':
    case 'media':
    case 'browser':
      return true
    default:
      return false
  }
}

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
  { value: 'stinger', label: 'Stinger' }
]

export interface SceneTransition {
  kind: TransitionKind
  durationMs: number
  /** Stinger: a video, normally with transparency, played over the change. */
  path: string
  /** Stinger: how far into the video the scene underneath is swapped, ms. */
  cutMs: number
  /** Stinger: how loud its sound is, 0-1. */
  volume: number
  /** Stinger: whether its sound goes to the stream, to the streamer, or both. */
  monitor: AudioMonitor
}

/**
 * A stinger the studio has come across - from a pack, an import or a file
 * picked by hand - kept so it can be chosen again by name after another
 * transition has taken its place.
 */
export interface SavedStinger {
  name: string
  path: string
  cutMs: number
  volume: number
  monitor: AudioMonitor
}

export const DEFAULT_TRANSITION: SceneTransition = {
  kind: 'cut',
  durationMs: 400,
  path: '',
  cutMs: 500,
  volume: 1,
  monitor: 'off'
}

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
export type AlertKind = (typeof ALERT_KINDS)[number]

export const ALERT_KIND_LABELS: Record<AlertKind, string> = {
  follow: 'Follow',
  subscription: 'Subscription',
  gift: 'Gifted subs',
  cheer: 'Cheer',
  raid: 'Raid',
  donation: 'Tip'
}

/** What a template can have filled in, and what each stands for. */
export const ALERT_VARIABLES: { token: string; label: string }[] = [
  { token: 'name', label: 'Who it was' },
  { token: 'amount', label: 'How much - bits, months, viewers, a tip' },
  { token: 'detail', label: 'What they did, in words' },
  { token: 'message', label: 'The message they left' },
  { token: 'destination', label: 'Which of your destinations it happened on, by the name you gave it' },
  { token: 'platform', label: 'The platform it happened on - Twitch, YouTube, Kick' }
]

/** How the filled-in words of an alert move while it is up. */
export type TextEffect = 'none' | 'wave' | 'bounce' | 'pulse' | 'shake'

export const TEXT_EFFECTS: { value: TextEffect; label: string }[] = [
  { value: 'none', label: 'Still' },
  { value: 'wave', label: 'Wave' },
  { value: 'bounce', label: 'Bounce' },
  { value: 'pulse', label: 'Pulse' },
  { value: 'shake', label: 'Shake' }
]

/**
 * The settings of an alert box that one kind of event may have its own
 * version of. Anything a variant leaves out is taken from the box.
 */
export const ALERT_VARIANT_KEYS = [
  'template',
  'path',
  'imagePlace',
  'soundPath',
  'volume',
  'monitor',
  'duration',
  'waitMs',
  'enter',
  'exit',
  'animMs',
  'exitMs',
  'textDelayMs',
  'textEnter',
  'textEffect',
  'color',
  'accentColor',
  'amountColor',
  'messageColor',
  'fontFamily',
  'bold',
  'italic',
  'uppercase',
  'outline',
  'outlineColor',
  'background',
  'backgroundColor',
  'backgroundOpacity'
] as const satisfies readonly (keyof SceneSource)[]

export type AlertVariant = Partial<Pick<SceneSource, (typeof ALERT_VARIANT_KEYS)[number]>>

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
  /** Degrees clockwise about the centre of the box. */
  rotation?: number
  /**
   * How much of the content is cut off each side, as a fraction of its own
   * size - so a crop still fits when a window or a camera changes resolution.
   */
  cropLeft?: number
  cropTop?: number
  cropRight?: number
  cropBottom?: number
  /** Fill the box whatever the content's shape, instead of fitting inside it. */
  stretch?: boolean
  /**
   * Set on a source brought in from another program whose size could not be
   * known until its content was opened: how that program scaled and cropped
   * it, in the content's own pixels. Used once, then removed.
   */
  importFit?: ImportFit
  /** How the source is combined with what is behind it. */
  blend?: BlendMode
  /** Applied in order to the picture before it reaches the canvas. */
  filters?: SourceFilter[]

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
  /** Media file or slide show that does not loop: show nothing once it has finished. */
  hideWhenDone?: boolean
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
  /** Alert box: the colour of the name wherever the template puts it. */
  accentColor?: string
  /** Alert box: the colours of the amount and of the sender's own message. */
  amountColor?: string
  messageColor?: string
  /** Alert box: how long an alert waits before it appears, ms. */
  waitMs?: number
  /** Alert box: how long leaving takes, ms; arriving takes `animMs`. */
  exitMs?: number
  /** Alert box: how long after the picture the words arrive, ms, and how. */
  textDelayMs?: number
  textEnter?: AnimationKind
  /** Alert box: how the filled-in words move while the alert is up. */
  textEffect?: TextEffect
  /** Alert box: the events that look different from the rest, and how. */
  variants?: Partial<Record<AlertKind, AlertVariant>>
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
  /** Where text sits in a box taller than it. */
  valign?: 'top' | 'middle' | 'bottom'
  /** Text read from a file: show only this many of its last lines. 0 = all of it. */
  chatLines?: number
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
  /** Browser source: load the page afresh each time its scene goes on air. */
  refreshOnActivate?: boolean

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
export const COMMON_DEFAULTS: Partial<SceneSource> = {
  enter: 'none',
  exit: 'none',
  animMs: 400,
  flipH: false,
  flipV: false,
  rotation: 0,
  cropLeft: 0,
  cropTop: 0,
  cropRight: 0,
  cropBottom: 0,
  stretch: false,
  blend: 'normal',
  filters: []
}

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
    shuffle: false,
    hideWhenDone: false
  },
  media: {
    path: '',
    loop: true,
    restartOnActivate: true,
    hideWhenDone: true,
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
  text: { ...TEXT_STYLE, text: 'Your text here', fromFile: false, path: '', valign: 'middle', chatLines: 0 },
  color: { color: '#7c5cff' },
  browser: {
    url: '',
    pageWidth: 1280,
    pageHeight: 720,
    pageFps: 30,
    css: DEFAULT_BROWSER_CSS,
    muted: false,
    refreshOnActivate: false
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
    amountColor: '#ffd166',
    messageColor: '#ffffff',
    enter: 'pop',
    exit: 'fade',
    animMs: 350,
    exitMs: 350,
    waitMs: 0,
    textDelayMs: 0,
    textEnter: 'none',
    textEffect: 'none',
    variants: {},
    path: '',
    imagePlace: 'above',
    soundPath: '',
    volume: 1,
    monitor: 'off'
  },
  viewers: { ...TEXT_STYLE, prefix: 'Viewers: ', valign: 'middle' },
  label: { ...TEXT_STYLE, labelKind: 'uptime', prefix: '', valign: 'middle' }
}

export interface Scene {
  id: string
  name: string
  /** Bottom-most first, which is the order they are painted in. */
  sources: SceneSource[]
  /**
   * The levels this scene gives the mixer strips that follow the scene, by
   * channel id. A following strip the scene has no level for keeps its own.
   */
  audio?: Record<string, SceneLevel>
}

/** A mixer strip's level in one scene. */
export interface SceneLevel {
  /** 0-1. */
  volume: number
  muted: boolean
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
 * One strip on the mixer that Hydracast captures itself:
 *
 * - `output` - everything an output device plays.
 * - `input` - a microphone or line in.
 * - `app` - one program's sound, whichever output it plays to.
 * - `game` - the sound of the game Game capture is showing, following it from
 *   game to game.
 *
 * A channel is on the mixer because it was activated there; removing it is
 * what deactivates it.
 */
export interface AudioChannel extends AudioFx {
  id: string
  kind: AudioChannelKind
  name: string
  /**
   * Output or input: the device, empty = the system default. App: the
   * program, as `discord.exe`. Game: unused.
   */
  deviceId: string
  /** The device's or program's own name, kept to find a device again should its id change. */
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
  /**
   * Takes its volume and mute from the scene on air, so each scene can have
   * its own. Its own `volume` and `muted` are what a scene not yet set uses.
   */
  followScene?: boolean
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

export type AudioChannelKind = 'output' | 'input' | 'app' | 'game'

export const AUDIO_CHANNEL_KINDS: AudioChannelKind[] = ['output', 'input', 'app', 'game']

/** A device as the mixer offers it for activation. */
export interface AudioDevice {
  /** Empty = the system default. */
  id: string
  name: string
}

/** A running program as the mixer offers it for activation. */
export interface AudioApp {
  /** Its program file, as `Discord.exe`. */
  exe: string
  /** Its product name, as `Discord`. */
  name: string
  /** 2 playing sound now, 1 has sound open but is quiet, 0 has only a window. */
  state: 0 | 1 | 2
}

const DEFAULT_NAMES: Record<AudioChannelKind, string> = {
  output: 'Desktop audio',
  input: 'Microphone',
  app: 'Application audio',
  game: 'Game audio'
}

/** Chromium's `window:<handle>:0` as the audio helper names it, `window:<handle>`. */
export function gameWindowId(target: string | null): string | null {
  const handle = /^window:(\d+)(?::|$)/.exec(target ?? '')?.[1]
  return handle ? `window:${handle}` : null
}

/** The program an app channel captures, compared without regard to case. */
export const sameProgram = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

export function newAudioChannel(
  id: string,
  kind: AudioChannelKind,
  device: AudioDevice
): AudioChannel {
  return {
    ...DEFAULT_CHANNEL,
    id,
    kind,
    name: device.name || DEFAULT_NAMES[kind],
    deviceId: kind === 'game' ? '' : device.id,
    deviceName: device.id ? device.name : ''
  }
}

/** The scenes being arranged in studio mode, apart from what is on air. */
export interface StudioDraft {
  scenes: Scene[]
  activeSceneId: string
}

/**
 * A set of scenes kept under a name: one for each kind of stream, or each
 * game. The collection in use has its scenes in the studio itself; the others
 * wait here.
 */
export interface SceneCollection {
  id: string
  name: string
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
  /** Which of several cards from the encoder's maker to encode on; 0 is the first. */
  encoderDevice?: number
  /** What is on air. */
  scenes: Scene[]
  activeSceneId: string
  /**
   * Studio mode: a copy of the scenes that edits go to instead, until they are
   * pushed live. Null in live mode, where every edit is on air at once.
   */
  draft: StudioDraft | null
  /** The collection whose scenes these are. */
  collection: { id: string; name: string }
  /** Every other collection, with the scenes it holds. */
  collections: SceneCollection[]
  /** Played whenever the scene on air changes. */
  transition: SceneTransition
  /** Every stinger met so far, whether or not it is the one in use. */
  stingers: SavedStinger[]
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

/** A click, scroll or key press handed on to the page behind a browser source. */
export interface BrowserInput {
  type: 'mouseDown' | 'mouseUp' | 'mouseMove' | 'mouseWheel' | 'keyDown' | 'keyUp' | 'char'
  /** Page pixels. */
  x?: number
  y?: number
  button?: 'left' | 'middle' | 'right'
  clickCount?: number
  deltaX?: number
  deltaY?: number
  /** A key as Electron names it: "a", "Enter", "Backspace". */
  keyCode?: string
  modifiers?: string[]
}

/** A monitor a projector can be opened on. */
export interface DisplayInfo {
  id: number
  label: string
  width: number
  height: number
  primary: boolean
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
  collection: { id: 'collection-main', name: 'Scenes' },
  collections: [],
  transition: { ...DEFAULT_TRANSITION },
  stingers: [],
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
    height: Math.max(MIN_SOURCE_SIZE, num(raw.height, 180)),
    rotation: normalizeAngle(num(raw.rotation, 0)),
    ...cropOf(raw),
    stretch: !!raw.stretch,
    blend: BLEND_MODES.some((b) => b.value === raw.blend) ? raw.blend : 'normal',
    filters: ensureFilters(raw.filters),
    importFit: ensureImportFit(raw.importFit),
    ...(kind === 'alert' ? { variants: ensureVariants(raw.variants) } : {})
  }
}

function ensureImportFit(raw: unknown): ImportFit | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const f = raw as Partial<ImportFit>
  const fit: ImportFit = {
    x: num(f.x, 0),
    y: num(f.y, 0),
    scaleX: num(f.scaleX, 1) || 1,
    scaleY: num(f.scaleY, 1) || 1,
    cropLeft: Math.max(0, num(f.cropLeft, 0)),
    cropTop: Math.max(0, num(f.cropTop, 0)),
    cropRight: Math.max(0, num(f.cropRight, 0)),
    cropBottom: Math.max(0, num(f.cropBottom, 0))
  }
  if (typeof f.textHeight === 'number' && f.textHeight > 0) fit.textHeight = f.textHeight
  return fit
}

/** Keeps of an alert box's variants only the events and settings that exist. */
function ensureVariants(raw: unknown): Partial<Record<AlertKind, AlertVariant>> {
  const out: Partial<Record<AlertKind, AlertVariant>> = {}
  if (!raw || typeof raw !== 'object') return out
  for (const kind of ALERT_KINDS) {
    const variant = (raw as Record<string, unknown>)[kind]
    if (!variant || typeof variant !== 'object') continue
    const kept: Record<string, unknown> = {}
    for (const key of ALERT_VARIANT_KEYS) {
      const value = (variant as Record<string, unknown>)[key]
      if (['string', 'number', 'boolean'].includes(typeof value)) kept[key] = value
    }
    out[kind] = kept as AlertVariant
  }
  return out
}

/** An alert box as it is for one kind of event: its own settings over the box's. */
export function alertFor(source: SceneSource, kind: string): SceneSource {
  const variant = source.variants?.[kind as AlertKind]
  return variant ? { ...source, ...variant } : source
}

/** How an alert's time is spent, ms from the moment it reaches the head of the queue. */
export interface AlertTiming {
  /** Nothing is shown before this. */
  delay: number
  enter: number
  /** Fully up, between arriving and leaving. */
  hold: number
  exit: number
  /** When the words start to arrive, from the same moment. */
  textAt: number
  total: number
}

export function alertTiming(source: SceneSource): AlertTiming {
  const shown = clamp(num(source.duration, 6), 1, 120) * 1000
  const delay = clamp(num(source.waitMs, 0), 0, 30000)
  // Arriving and leaving share the time on screen; they never overrun it.
  const enter = Math.min(clamp(num(source.animMs, 350), 0, 5000), shown / 2)
  const exit = Math.min(clamp(num(source.exitMs, num(source.animMs, 350)), 0, 5000), shown / 2)
  const textDelay = Math.min(clamp(num(source.textDelayMs, 0), 0, 30000), Math.max(0, shown - exit))
  return {
    delay,
    enter,
    hold: shown - enter - exit,
    exit,
    textAt: delay + textDelay,
    total: delay + shown
  }
}

/** Degrees brought into -180 (exclusive) to 180. */
export function normalizeAngle(degrees: number): number {
  const turned = ((degrees % 360) + 360) % 360
  return turned > 180 ? turned - 360 : turned
}

type Crop = Required<Pick<SceneSource, 'cropLeft' | 'cropTop' | 'cropRight' | 'cropBottom'>>

/**
 * A source's crop, in range. Each side is held to what the opposite side has
 * left, so the two can never meet and leave nothing to show.
 */
export function cropOf(source: Partial<SceneSource>): Crop {
  const side = (value: unknown): number => clamp(num(value, 0), 0, MAX_CROP)
  const pair = (a: number, b: number): [number, number] =>
    a + b <= MAX_CROP ? [a, b] : [a, Math.max(0, MAX_CROP - a)]
  const [cropLeft, cropRight] = pair(side(source.cropLeft), side(source.cropRight))
  const [cropTop, cropBottom] = pair(side(source.cropTop), side(source.cropBottom))
  return { cropLeft, cropTop, cropRight, cropBottom }
}

/** The part of content `width` by `height` that a source's crop leaves, in its own pixels. */
export function croppedRect(source: Partial<SceneSource>, width: number, height: number): Box {
  const crop = cropOf(source)
  return {
    x: width * crop.cropLeft,
    y: height * crop.cropTop,
    width: Math.max(1, width * (1 - crop.cropLeft - crop.cropRight)),
    height: Math.max(1, height * (1 - crop.cropTop - crop.cropBottom))
  }
}

/** Where a source's content is painted in its box: fitted inside, or filling it. */
export function contentRect(source: SceneSource, naturalWidth: number, naturalHeight: number): Box {
  if (source.stretch) return { x: source.x, y: source.y, width: source.width, height: source.height }
  return containRect(source, naturalWidth, naturalHeight)
}

function ensureChannel(raw: Partial<AudioChannel>, index: number): AudioChannel | null {
  const kind: AudioChannelKind = AUDIO_CHANNEL_KINDS.includes(raw.kind as AudioChannelKind)
    ? (raw.kind as AudioChannelKind)
    : 'output'
  const base = newAudioChannel(raw.id || `channel-${index}`, kind, {
    id: typeof raw.deviceId === 'string' ? raw.deviceId : '',
    name: ''
  })
  // An app channel is nothing without its program, and is named by nothing
  // but a program file: it reaches the capture helper's command line.
  if (kind === 'app' && !/^[^\\/:*?"<>|\r\n\t]+\.exe$/i.test(base.deviceId)) return null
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
    compressorRatio: clamp(num(raw.compressorRatio, base.compressorRatio), 1, 20),
    followScene: raw.followScene === true
  }
}

/** A scene's saved levels, with anything malformed left out. */
function ensureSceneAudio(raw: unknown): Record<string, SceneLevel> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const out: Record<string, SceneLevel> = {}
  for (const [id, level] of Object.entries(raw as Record<string, Partial<SceneLevel>>)) {
    if (!id || !level || typeof level !== 'object') continue
    out[id] = { volume: clamp(num(level.volume, 1), 0, 1), muted: level.muted === true }
  }
  return Object.keys(out).length ? out : undefined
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
    .filter((c): c is AudioChannel => !!c && (seen.has(c.id) ? false : (seen.add(c.id), true)))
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
          .map(ensureSource),
        ...(ensureSceneAudio(s.audio) ? { audio: ensureSceneAudio(s.audio) } : {})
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

  // Whatever stinger the transition names is kept, including the one left
  // behind by a studio saved before stingers were remembered.
  return keepStinger({
    enabled: raw?.enabled ?? enabledDefault,
    width: even(clamp(num(raw?.width, base.width), 160, 3840)),
    height: even(clamp(num(raw?.height, base.height), 90, 3840)),
    fps: clamp(Math.round(num(raw?.fps, base.fps)), 1, 60),
    videoBitrate: clamp(Math.round(num(raw?.videoBitrate, base.videoBitrate)), 300, 51000),
    audioBitrate: clamp(Math.round(num(raw?.audioBitrate, base.audioBitrate)), 32, 320),
    encoder: raw?.encoder ?? base.encoder,
    encoderDevice: clamp(Math.round(num(raw?.encoderDevice, 0)), 0, 7),
    scenes,
    activeSceneId: scenes.some((s) => s.id === raw?.activeSceneId)
      ? raw!.activeSceneId!
      : scenes[0].id,
    draft,
    ...ensureCollections(raw),
    transition: ensureTransition(raw?.transition),
    stingers: ensureStingers(raw?.stingers),
    audio: { channels: ensureChannels(raw?.audio, lifted) }
  })
}

function ensureCollections(
  raw: Partial<StudioConfig> | undefined
): Pick<StudioConfig, 'collection' | 'collections'> {
  const base = DEFAULT_STUDIO.collection
  const collection = {
    id: typeof raw?.collection?.id === 'string' && raw.collection.id ? raw.collection.id : base.id,
    name: (typeof raw?.collection?.name === 'string' && raw.collection.name.trim()) || base.name
  }
  const seen = new Set([collection.id])
  const collections: SceneCollection[] = []
  for (const [i, c] of (Array.isArray(raw?.collections) ? raw!.collections : []).entries()) {
    if (!c || typeof c !== 'object') continue
    const id = typeof c.id === 'string' && c.id ? c.id : `collection-${i}-${Date.now().toString(36)}`
    if (seen.has(id)) continue
    seen.add(id)
    const scenes = ensureScenes(c.scenes)
    if (!scenes.length) scenes.push({ id: `scene-${id}`, name: 'Scene', sources: [] })
    collections.push({
      id,
      name: (typeof c.name === 'string' && c.name.trim()) || `Collection ${i + 2}`,
      scenes,
      activeSceneId: scenes.some((s) => s.id === c.activeSceneId) ? c.activeSceneId : scenes[0].id
    })
  }
  return { collection, collections }
}

/** Every collection's id and name, the one in use first. */
export function collectionList(studio: StudioConfig): { id: string; name: string }[] {
  return [studio.collection, ...studio.collections.map(({ id, name }) => ({ id, name }))]
}

/** The collection in use, packed up the way the others are kept. */
const shelved = (studio: StudioConfig): SceneCollection => ({
  ...studio.collection,
  scenes: studio.scenes,
  activeSceneId: studio.activeSceneId
})

/**
 * Puts another collection's scenes in use and shelves the current ones. What
 * studio mode had not pushed belongs to the collection being left, so it goes.
 */
export function switchCollection(studio: StudioConfig, id: string): StudioConfig {
  const next = studio.collections.find((c) => c.id === id)
  if (!next) return studio
  const scenes = next.scenes
  return {
    ...studio,
    collection: { id: next.id, name: next.name },
    collections: [...studio.collections.filter((c) => c.id !== id), shelved(studio)],
    scenes,
    activeSceneId: next.activeSceneId,
    draft: studio.draft ? { scenes, activeSceneId: next.activeSceneId } : null
  }
}

/**
 * The same scenes under ids of their own, so nothing in one collection can
 * point into another - nested scenes and folders follow their copies.
 */
export function copyScenes(
  from: Scene[],
  activeSceneId: string,
  makeId: () => string
): { scenes: Scene[]; activeSceneId: string } {
  const sceneIds = new Map(from.map((s) => [s.id, makeId()]))
  const scenes = from.map((scene) => {
    const ids = new Map(scene.sources.map((s) => [s.id, makeId()]))
    return {
      id: sceneIds.get(scene.id)!,
      name: scene.name,
      sources: scene.sources.map((s) => {
        const out: SceneSource = { ...structuredClone(s), id: ids.get(s.id)! }
        if (s.groupId && ids.has(s.groupId)) out.groupId = ids.get(s.groupId)!
        if (s.kind === 'scene') out.sceneId = sceneIds.get(s.sceneId ?? '') ?? ''
        return out
      })
    }
  })
  return { scenes, activeSceneId: sceneIds.get(activeSceneId) ?? scenes[0]?.id ?? '' }
}

/** Starts a new collection - empty, or a copy of the one in use - and switches to it. */
export function addCollection(
  studio: StudioConfig,
  name: string,
  makeId: () => string,
  copy = false
): StudioConfig {
  const id = makeId()
  let scenes: Scene[]
  let activeSceneId: string
  if (copy) {
    ;({ scenes, activeSceneId } = copyScenes(studio.scenes, studio.activeSceneId, makeId))
  } else {
    activeSceneId = makeId()
    scenes = [{ id: activeSceneId, name: 'Scene', sources: [] }]
  }
  const taken = collectionList(studio).map((c) => c.name)
  const added: SceneCollection = { id, name: uniqueName(name, taken, 'Collection'), scenes, activeSceneId }
  return switchCollection({ ...studio, collections: [...studio.collections, added] }, id)
}

/** Adds a collection made elsewhere - an import - under a name of its own, and switches to it. */
export function addCollectionWith(
  studio: StudioConfig,
  id: string,
  name: string,
  scenes: Scene[],
  activeSceneId: string
): StudioConfig {
  if (!scenes.length) return studio
  const taken = collectionList(studio).map((c) => c.name)
  const added: SceneCollection = {
    id,
    name: uniqueName(name, taken, 'Collection'),
    scenes,
    activeSceneId: scenes.some((s) => s.id === activeSceneId) ? activeSceneId : scenes[0].id
  }
  return switchCollection({ ...studio, collections: [...studio.collections, added] }, id)
}

export function renameCollection(studio: StudioConfig, name: string): StudioConfig {
  const taken = studio.collections.map((c) => c.name)
  return { ...studio, collection: { ...studio.collection, name: uniqueName(name, taken, 'Collection') } }
}

/** Removes the collection in use and switches to another. The last one cannot go. */
export function removeCollection(studio: StudioConfig): StudioConfig {
  const next = studio.collections[0]
  if (!next) return studio
  const gone = studio.collection.id
  const switched = switchCollection(studio, next.id)
  return { ...switched, collections: switched.collections.filter((c) => c.id !== gone) }
}

export function ensureTransition(raw: Partial<SceneTransition> | undefined): SceneTransition {
  const base = DEFAULT_TRANSITION
  return {
    kind: TRANSITIONS.some((t) => t.value === raw?.kind) ? raw!.kind! : base.kind,
    durationMs: clamp(Math.round(num(raw?.durationMs, base.durationMs)), 50, MAX_TRANSITION_MS),
    path: typeof raw?.path === 'string' ? raw.path : '',
    cutMs: clamp(Math.round(num(raw?.cutMs, base.cutMs)), 0, 60000),
    volume: clamp(num(raw?.volume, base.volume), 0, 1),
    monitor: raw?.monitor === 'monitor' || raw?.monitor === 'both' ? raw.monitor : 'off'
  }
}

function ensureStingers(raw: unknown): SavedStinger[] {
  const out: SavedStinger[] = []
  for (const item of Array.isArray(raw) ? raw : []) {
    const path = typeof item?.path === 'string' ? item.path : ''
    if (!path || out.some((s) => s.path === path)) continue
    const { cutMs, volume, monitor } = ensureTransition(item)
    out.push({ name: (typeof item.name === 'string' && item.name.trim()) || stingerName(path), path, cutMs, volume, monitor })
  }
  return out
}

const stingerName = (file: string): string => (file.split(/[\\/]/).pop() ?? '').replace(/\.[^.]+$/, '') || 'Stinger'

/**
 * Remembers a stinger. One already known keeps its name and takes the new
 * settings; a new one is named after where it came from, or after its file.
 */
export function addStinger(
  studio: StudioConfig,
  stinger: Pick<SceneTransition, 'path' | 'cutMs' | 'volume' | 'monitor'>,
  name?: string
): StudioConfig {
  if (!stinger.path) return studio
  const { path, cutMs, volume, monitor } = stinger
  const known = studio.stingers.find((s) => s.path === path)
  if (known) {
    if (known.cutMs === cutMs && known.volume === volume && known.monitor === monitor) return studio
    return { ...studio, stingers: studio.stingers.map((s) => (s === known ? { ...s, cutMs, volume, monitor } : s)) }
  }
  const named = uniqueName(name?.trim() || stingerName(path), studio.stingers.map((s) => s.name), 'Stinger')
  return { ...studio, stingers: [...studio.stingers, { name: named, path, cutMs, volume, monitor }] }
}

/** Remembers the stinger the transition names, and keeps its saved settings in step. */
export function keepStinger(studio: StudioConfig, name?: string): StudioConfig {
  return addStinger(studio, studio.transition, name)
}

/** Switches to a remembered stinger, with the settings it was left with. */
export function pickStinger(studio: StudioConfig, path: string): StudioConfig {
  const saved = studio.stingers.find((s) => s.path === path)
  if (!saved) return studio
  const { cutMs, volume, monitor } = saved
  return { ...studio, transition: { ...studio.transition, kind: 'stinger', path, cutMs, volume, monitor } }
}

/** Forgets a stinger. If it was the one in use, scenes change with a cut. */
export function forgetStinger(studio: StudioConfig, path: string): StudioConfig {
  const stingers = studio.stingers.filter((s) => s.path !== path)
  if (studio.transition.path !== path) return { ...studio, stingers }
  const kind = studio.transition.kind === 'stinger' ? 'cut' : studio.transition.kind
  return { ...studio, stingers, transition: { ...studio.transition, kind, path: '' } }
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
  /** The name of the destination the event came from. */
  destination?: string
}

/** A value to fill in, written either way: `{name}` or `$name`. */
const ALERT_TOKEN = /\{(\w+)\}|\$([a-z]+)/gi

/**
 * Writes an alert from its template. A line whose tokens all came up empty is
 * dropped, so "{message}" on a line of its own costs nothing when there is no
 * message. `accent` lists the lines that carry the name.
 */
export function formatAlert(
  template: string | undefined,
  event: AlertContent
): { text: string; accent: number[]; lines: AlertRun[][] } {
  const message = event.message ?? ''
  const values: Record<string, string> = {
    name: event.actor,
    detail: event.detail,
    amount: event.amountLabel ?? '',
    message: message.length > 70 ? `${message.slice(0, 67)}...` : message,
    platform: event.platform ?? '',
    destination: event.destination ?? event.platform ?? ''
  }
  const lines: string[] = []
  const runs: AlertRun[][] = []
  const accent: number[] = []
  for (const raw of (template?.trim() ? template : DEFAULT_ALERT_TEMPLATE).split('\n')) {
    // The same line as runs: what was typed, and each value that was filled in.
    const parts: AlertRun[] = []
    let last = 0
    for (const match of raw.matchAll(ALERT_TOKEN)) {
      const token = (match[1] ?? match[2]).toLowerCase()
      if (!(token in values)) continue
      parts.push({ text: raw.slice(last, match.index) })
      parts.push({ text: values[token], token })
      last = match.index! + match[0].length
    }
    parts.push({ text: raw.slice(last) })
    const tidy = tidyRuns(parts)
    if (!tidy.length) continue
    if (/\{name\}|\$name\b/i.test(raw)) accent.push(lines.length)
    lines.push(tidy.map((r) => r.text).join(''))
    runs.push(tidy)
  }
  return { text: lines.join('\n'), accent, lines: runs }
}

/** A stretch of an alert's line: typed text, or a value and the token it came from. */
export interface AlertRun {
  text: string
  token?: string
}

/** Collapses the spaces of a line across its runs and drops what is left empty. */
function tidyRuns(parts: AlertRun[]): AlertRun[] {
  const out: AlertRun[] = []
  let line = ''
  for (const part of parts) {
    let text = part.text.replace(/\s+/g, ' ')
    if (!line || line.endsWith(' ')) text = text.replace(/^ /, '')
    if (!text) continue
    line += text
    out.push({ ...part, text })
  }
  while (out.length) {
    const tail = out[out.length - 1]
    const trimmed = tail.text.replace(/ +$/, '')
    if (trimmed) {
      tail.text = trimmed
      break
    }
    out.pop()
  }
  return out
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

/* ----------------------------------------------------- per-scene levels ---*/

/** A strip's volume and mute as the scene on air has them. */
export function channelLevel(studio: StudioConfig, channel: AudioChannel): SceneLevel {
  const own = { volume: channel.volume, muted: channel.muted }
  if (!channel.followScene) return own
  const scene = studio.scenes.find((s) => s.id === studio.activeSceneId)
  return scene?.audio?.[channel.id] ?? own
}

/** The mixer's channels with the levels of the scene on air: what is heard. */
export function channelsOnAir(studio: StudioConfig): AudioChannel[] {
  return studio.audio.channels.map((c) => {
    if (!c.followScene) return c
    const level = channelLevel(studio, c)
    return level.volume === c.volume && level.muted === c.muted ? c : { ...c, ...level }
  })
}

/**
 * Changes a mixer strip. A strip that follows the scene has its volume and
 * mute saved to the scene on air - and to that scene in the draft, so the
 * next push does not undo a fader moved while live. Turning following on
 * starts every scene at the level the strip had.
 */
export function patchChannel(
  studio: StudioConfig,
  channelId: string,
  change: Partial<AudioChannel>
): StudioConfig {
  const channel = studio.audio.channels.find((c) => c.id === channelId)
  if (!channel) return studio
  const { volume, muted, ...rest } = change
  const following = rest.followScene ?? channel.followScene
  const level: Partial<SceneLevel> = {}
  if (volume !== undefined) level.volume = volume
  if (muted !== undefined) level.muted = muted

  const own: Partial<AudioChannel> = following ? rest : change
  let next: StudioConfig = {
    ...studio,
    audio: {
      ...studio.audio,
      channels: studio.audio.channels.map((c) =>
        c.id === channelId ? { ...c, ...own, id: c.id, kind: c.kind } : c
      )
    }
  }
  if (!following || !Object.keys(level).length) return next

  const current = channelLevel(studio, channel)
  const sceneId = studio.activeSceneId
  const inScenes = (scenes: Scene[]): Scene[] =>
    scenes.map((scene) =>
      scene.id === sceneId
        ? {
            ...scene,
            audio: {
              ...scene.audio,
              [channelId]: { ...(scene.audio?.[channelId] ?? current), ...level }
            }
          }
        : scene
    )
  next = {
    ...next,
    scenes: inScenes(next.scenes),
    draft: next.draft ? { ...next.draft, scenes: inScenes(next.draft.scenes) } : null
  }
  return next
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

/** Patches several sources of a scene at once, each with its own change. */
export function patchSources(
  studio: StudioConfig,
  sceneId: string,
  changes: Record<string, Partial<SceneSource>>
): StudioConfig {
  return mapScene(studio, sceneId, (scene) => ({
    ...scene,
    sources: scene.sources.map((s) => (changes[s.id] ? { ...s, ...changes[s.id], id: s.id } : s))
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

/** Moves a source in front of, or behind, every neighbour it has. See `reorderSource`. */
export function orderSource(
  studio: StudioConfig,
  sceneId: string,
  sourceId: string,
  to: 'front' | 'back'
): StudioConfig {
  return mapScene(studio, sceneId, (scene) => {
    const rows = toRows(scene)
    const moving = rows.find((s) => s.id === sourceId)
    if (!moving) return scene
    const group = moving.groupId ?? null
    const siblings = rows.filter((s) => (s.groupId ?? null) === group && s !== moving)
    if (!siblings.length) return scene
    if (to === 'front') return moveInScene(scene, sourceId, siblings[0].id, group)
    // The very back of the list; tidying keeps a folder's source inside its folder.
    return moveInScene(scene, sourceId, null, group)
  })
}

/**
 * A source ready to be put somewhere else: a copy with fresh ids. A folder is
 * copied with what is in it, so the result is a list, front-most first.
 */
export function copySources(scene: Scene, sourceId: string, makeId: () => string): SceneSource[] {
  const rows = toRows(scene)
  const source = rows.find((s) => s.id === sourceId)
  if (!source) return []
  const id = makeId()
  const copy: SceneSource = structuredClone({ ...source, id })
  if (source.kind !== 'folder') {
    delete copy.groupId
    return [copy]
  }
  const inside = rows
    .filter((s) => s.groupId === source.id)
    .map((s) => structuredClone({ ...s, id: makeId(), groupId: id }))
  return [copy, ...inside]
}

/**
 * Puts copied sources into a scene, in front of `beforeId` or of everything.
 * Names are made unique, and filters get ids of their own.
 */
export function pasteSources(
  studio: StudioConfig,
  sceneId: string,
  copied: SceneSource[],
  makeId: () => string,
  beforeId: string | null = null,
  groupId: string | null = null
): StudioConfig {
  if (!copied.length) return studio
  return mapScene(studio, sceneId, (scene) => {
    const rows = toRows(scene)
    const names = rows.map((s) => s.name)
    const ids = new Map(copied.map((s) => [s.id, makeId()]))
    const fresh = copied.map((s, i) => {
      const name = uniqueName(s.name, names, sourceKindLabel(s.kind))
      names.push(name)
      const next: SceneSource = {
        ...structuredClone(s),
        id: ids.get(s.id)!,
        name,
        filters: (s.filters ?? []).map((f) => ({ ...f, id: makeId() }))
      }
      const parent = s.groupId ? ids.get(s.groupId) : undefined
      if (parent) next.groupId = parent
      else if (i === 0 && groupId && s.kind !== 'folder') next.groupId = groupId
      else delete next.groupId
      return next
    })
    let at = beforeId ? rows.findIndex((s) => s.id === beforeId) : 0
    if (at < 0) at = 0
    rows.splice(at, 0, ...fresh)
    return tidyScene({ ...scene, sources: rows.reverse() })
  })
}

/** Copies a source in place: the copy sits directly in front of the original. */
export function duplicateSource(
  studio: StudioConfig,
  sceneId: string,
  sourceId: string,
  makeId: () => string
): { studio: StudioConfig; id: string | null } {
  const scene = studio.scenes.find((s) => s.id === sceneId)
  const source = scene?.sources.find((s) => s.id === sourceId)
  if (!scene || !source) return { studio, id: null }
  const copied = copySources(scene, sourceId, makeId)
  const before = new Set(scene.sources.map((s) => s.id))
  const next = pasteSources(studio, sceneId, copied, makeId, sourceId, source.groupId ?? null)
  const added = next.scenes
    .find((s) => s.id === sceneId)!
    .sources.filter((s) => !before.has(s.id))
  // The copy of the source itself, rather than of something in its folder.
  const top = added.find((s) => !s.groupId || before.has(s.groupId)) ?? added[0]
  return { studio: next, id: top?.id ?? null }
}

/** Copies a scene, sources and all, and switches to the copy. */
export function duplicateScene(
  studio: StudioConfig,
  sceneId: string,
  makeId: () => string
): StudioConfig {
  const at = studio.scenes.findIndex((s) => s.id === sceneId)
  if (at < 0) return studio
  const scene = studio.scenes[at]
  const ids = new Map(scene.sources.map((s) => [s.id, makeId()]))
  const copy: Scene = {
    id: makeId(),
    name: uniqueName(
      `${scene.name} copy`,
      studio.scenes.map((s) => s.name),
      'Scene'
    ),
    sources: scene.sources.map((s) => {
      const next: SceneSource = {
        ...structuredClone(s),
        id: ids.get(s.id)!,
        filters: (s.filters ?? []).map((f) => ({ ...f, id: makeId() }))
      }
      if (s.groupId && ids.has(s.groupId)) next.groupId = ids.get(s.groupId)!
      return next
    }),
    ...(scene.audio ? { audio: structuredClone(scene.audio) } : {})
  }
  const scenes = [...studio.scenes]
  scenes.splice(at + 1, 0, copy)
  return { ...studio, scenes, activeSceneId: copy.id }
}

/** Moves a scene one place up (-1) or down (+1) its list. */
export function moveScene(studio: StudioConfig, sceneId: string, delta: -1 | 1): StudioConfig {
  const at = studio.scenes.findIndex((s) => s.id === sceneId)
  const to = at + delta
  if (at < 0 || to < 0 || to >= studio.scenes.length) return studio
  const scenes = [...studio.scenes]
  ;[scenes[at], scenes[to]] = [scenes[to], scenes[at]]
  return { ...studio, scenes }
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

/** A point turned `degrees` clockwise about a centre. */
export function rotatePoint(
  x: number,
  y: number,
  centerX: number,
  centerY: number,
  degrees: number
): { x: number; y: number } {
  if (!degrees) return { x, y }
  const a = (degrees * Math.PI) / 180
  const cos = Math.cos(a)
  const sin = Math.sin(a)
  const dx = x - centerX
  const dy = y - centerY
  return { x: centerX + dx * cos - dy * sin, y: centerY + dx * sin + dy * cos }
}

const centerOf = (box: Box): { x: number; y: number } => ({
  x: box.x + box.width / 2,
  y: box.y + box.height / 2
})

/** A canvas point as a rotated box sees it: where it would be were the box upright. */
export function toBoxSpace(box: Box, rotation: number, x: number, y: number): { x: number; y: number } {
  const c = centerOf(box)
  return rotatePoint(x, y, c.x, c.y, -rotation)
}

/**
 * Carries an edit made to a rotated box in its own upright space back to the
 * canvas. Rotation is about the centre, and resizing moves the centre, so the
 * new box is shifted to keep the corner that was held still where it was.
 */
function fromBoxSpace<T extends Box>(before: Box, rotation: number, after: T): T {
  if (!rotation) return after
  const c = centerOf(before)
  const moved = centerOf(after)
  const world = rotatePoint(moved.x, moved.y, c.x, c.y, rotation)
  return { ...after, x: world.x - after.width / 2, y: world.y - after.height / 2 }
}

/** The front-most visible, unlocked source under a canvas point. */
export function hitTest(scene: Scene, x: number, y: number): SceneSource | null {
  const sources = paintedSources(scene)
  for (let i = sources.length - 1; i >= 0; i--) {
    const s = sources[i]
    if (!s.visible || s.locked) continue
    const p = toBoxSpace(s, s.rotation ?? 0, x, y)
    if (p.x >= s.x && p.x <= s.x + s.width && p.y >= s.y && p.y <= s.y + s.height) return s
  }
  return null
}

export type ResizeHandle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'

export const RESIZE_HANDLES: ResizeHandle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']

const sidesOf = (handle: ResizeHandle): { west: boolean; east: boolean; north: boolean; south: boolean } => ({
  west: handle.includes('w'),
  east: handle.includes('e'),
  north: handle.includes('n'),
  south: handle.includes('s')
})

/**
 * Drags a corner or an edge of a box to a canvas point, holding the opposite
 * one still. A corner with `keepAspect` keeps the box's shape and follows
 * whichever axis the pointer has travelled further along; an edge only ever
 * moves its own side. `rotation` is the box's, in degrees.
 */
export function resizeBox(
  box: Box,
  handle: ResizeHandle,
  pointerX: number,
  pointerY: number,
  keepAspect: boolean,
  rotation = 0
): Box {
  const { west, east, north, south } = sidesOf(handle)
  const p = toBoxSpace(box, rotation, pointerX, pointerY)
  const anchorX = west ? box.x + box.width : box.x
  const anchorY = north ? box.y + box.height : box.y

  let width = west || east ? Math.max(MIN_SOURCE_SIZE, west ? anchorX - p.x : p.x - anchorX) : box.width
  let height =
    north || south ? Math.max(MIN_SOURCE_SIZE, north ? anchorY - p.y : p.y - anchorY) : box.height

  const corner = (west || east) && (north || south)
  if (corner && keepAspect && box.width > 0 && box.height > 0) {
    const scale = Math.max(width / box.width, height / box.height)
    width = Math.max(MIN_SOURCE_SIZE, box.width * scale)
    height = Math.max(MIN_SOURCE_SIZE, box.height * scale)
  }

  return fromBoxSpace(box, rotation, {
    x: west ? anchorX - width : anchorX,
    y: north ? anchorY - height : anchorY,
    width,
    height
  })
}

/** A source's place and its crop, which a crop drag changes together. */
export type CroppedBox = Box & Crop

/**
 * Drags a corner or an edge inwards to crop, or back out to uncrop. The
 * content stays exactly where it is and at the size it is: only the edge
 * moves over it, as far out as the content's own edge and no further.
 */
export function cropBox(
  source: Box & Partial<SceneSource>,
  handle: ResizeHandle,
  pointerX: number,
  pointerY: number
): CroppedBox {
  const rotation = source.rotation ?? 0
  const crop = cropOf(source)
  const box: Box = { x: source.x, y: source.y, width: source.width, height: source.height }
  const p = toBoxSpace(box, rotation, pointerX, pointerY)
  const { west, east, north, south } = sidesOf(handle)

  /**
   * One axis. `near` and `far` are the crop on the side at the box's start and
   * at its end; a mirrored source shows its content's far side at the start.
   */
  const axis = (
    start: number,
    size: number,
    cropStart: number,
    cropEnd: number,
    pointer: number,
    dragStart: boolean,
    dragEnd: boolean
  ): { start: number; size: number; cropStart: number; cropEnd: number } => {
    if (!dragStart && !dragEnd) return { start, size, cropStart, cropEnd }
    const shown = Math.max(0.0001, 1 - cropStart - cropEnd)
    // What the content would measure on the canvas with nothing cropped.
    const full = size / shown
    const least = MIN_SOURCE_SIZE / full
    if (dragStart) {
      const next = clamp(cropStart + (pointer - start) / full, 0, Math.max(0, 1 - cropEnd - least))
      const limited = Math.min(next, Math.max(cropStart, MAX_CROP - cropEnd))
      return {
        start: start + (limited - cropStart) * full,
        size: size - (limited - cropStart) * full,
        cropStart: limited,
        cropEnd
      }
    }
    const next = clamp(cropEnd + (start + size - pointer) / full, 0, Math.max(0, 1 - cropStart - least))
    const limited = Math.min(next, Math.max(cropEnd, MAX_CROP - cropStart))
    return { start, size: size - (limited - cropEnd) * full, cropStart, cropEnd: limited }
  }

  const flipH = !!source.flipH
  const flipV = !!source.flipV
  const h = axis(
    box.x,
    box.width,
    flipH ? crop.cropRight : crop.cropLeft,
    flipH ? crop.cropLeft : crop.cropRight,
    p.x,
    west,
    east
  )
  const v = axis(
    box.y,
    box.height,
    flipV ? crop.cropBottom : crop.cropTop,
    flipV ? crop.cropTop : crop.cropBottom,
    p.y,
    north,
    south
  )

  return fromBoxSpace(box, rotation, {
    x: h.start,
    y: v.start,
    width: h.size,
    height: v.size,
    cropLeft: flipH ? h.cropEnd : h.cropStart,
    cropRight: flipH ? h.cropStart : h.cropEnd,
    cropTop: flipV ? v.cropEnd : v.cropStart,
    cropBottom: flipV ? v.cropStart : v.cropEnd
  })
}

/**
 * Sets a source's crop by number. As with a crop drag, the content stays put
 * and the box closes in on what is left of it.
 */
export function applyCrop(source: SceneSource, change: Partial<Crop>): CroppedBox {
  const was = cropOf(source)
  const next = cropOf({ ...was, ...change })
  const fullWidth = source.width / Math.max(0.0001, 1 - was.cropLeft - was.cropRight)
  const fullHeight = source.height / Math.max(0.0001, 1 - was.cropTop - was.cropBottom)
  // Mirrored, the content's right-hand side is the one at the box's left.
  const startX = source.flipH ? next.cropRight - was.cropRight : next.cropLeft - was.cropLeft
  const startY = source.flipV ? next.cropBottom - was.cropBottom : next.cropTop - was.cropTop
  const box: Box = { x: source.x, y: source.y, width: source.width, height: source.height }
  return fromBoxSpace(box, source.rotation ?? 0, {
    x: source.x + startX * fullWidth,
    y: source.y + startY * fullHeight,
    width: Math.max(MIN_SOURCE_SIZE, fullWidth * (1 - next.cropLeft - next.cropRight)),
    height: Math.max(MIN_SOURCE_SIZE, fullHeight * (1 - next.cropTop - next.cropBottom)),
    ...next
  })
}

/** The angle, in degrees, that turning a box to point its top at a canvas point gives it. */
export function rotationTo(box: Box, pointerX: number, pointerY: number, snap: boolean): number {
  const c = centerOf(box)
  let degrees = (Math.atan2(pointerY - c.y, pointerX - c.x) * 180) / Math.PI + 90
  if (snap) degrees = Math.round(degrees / 15) * 15
  else {
    // The quarter turns are the ones wanted exactly, so they pull a little.
    const quarter = Math.round(degrees / 90) * 90
    if (Math.abs(degrees - quarter) < 3) degrees = quarter
  }
  return normalizeAngle(Math.round(degrees * 10) / 10)
}

export type TransformAction =
  | 'reset'
  | 'flipH'
  | 'flipV'
  | 'fit'
  | 'stretch'
  | 'center'
  | 'centerH'
  | 'centerV'
  | 'rotateCW'
  | 'rotateCCW'
  | 'rotate180'

const NO_CROP: Crop = { cropLeft: 0, cropTop: 0, cropRight: 0, cropBottom: 0 }

/**
 * What one of the Transform menu's commands changes about a source. `natural`
 * is the size of its content before any crop, when it has one.
 */
export function transformSource(
  source: SceneSource,
  action: TransformAction,
  canvasWidth: number,
  canvasHeight: number,
  natural: { width: number; height: number } | null
): Partial<SceneSource> {
  const rotation = source.rotation ?? 0
  // On its side, a source fills the canvas with its width up the height.
  const sideways = Math.abs(Math.abs(rotation) - 90) < 45
  const spanX = sideways ? canvasHeight : canvasWidth
  const spanY = sideways ? canvasWidth : canvasHeight
  const centred = (width: number, height: number): Box => ({
    x: Math.round((canvasWidth - width) / 2),
    y: Math.round((canvasHeight - height) / 2),
    width: Math.round(width),
    height: Math.round(height)
  })

  switch (action) {
    case 'flipH':
      return { flipH: !source.flipH }
    case 'flipV':
      return { flipV: !source.flipV }
    case 'rotateCW':
      return { rotation: normalizeAngle(rotation + 90) }
    case 'rotateCCW':
      return { rotation: normalizeAngle(rotation - 90) }
    case 'rotate180':
      return { rotation: normalizeAngle(rotation + 180) }
    case 'center':
      return centred(source.width, source.height)
    case 'centerH':
      return { x: Math.round((canvasWidth - source.width) / 2) }
    case 'centerV':
      return { y: Math.round((canvasHeight - source.height) / 2) }
    case 'stretch':
      return { ...centred(spanX, spanY), stretch: true }
    case 'fit': {
      // Something with no shape of its own simply fills the canvas.
      if (!hugsItsContent({ ...source, stretch: false })) return { ...centred(spanX, spanY), stretch: false }
      const shape = natural ? croppedRect(source, natural.width, natural.height) : source
      const fitted = containRect({ x: 0, y: 0, width: spanX, height: spanY }, shape.width, shape.height)
      return { ...centred(fitted.width, fitted.height), stretch: false }
    }
    case 'reset': {
      const upright = { rotation: 0, flipH: false, flipV: false, stretch: false, ...NO_CROP }
      if (!natural || !hugsItsContent({ ...source, stretch: false })) return upright
      // Its own size, or as much of that as the canvas has room for.
      const scale = Math.min(1, canvasWidth / natural.width, canvasHeight / natural.height)
      return {
        ...upright,
        x: 0,
        y: 0,
        width: Math.max(MIN_SOURCE_SIZE, Math.round(natural.width * scale)),
        height: Math.max(MIN_SOURCE_SIZE, Math.round(natural.height * scale))
      }
    }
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
    collections: studio.collections.map((c) => ({ ...c, scenes: rescale(c.scenes) })),
    draft: studio.draft ? { ...studio.draft, scenes: rescale(studio.draft.scenes) } : null
  }
}
