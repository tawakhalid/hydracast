/**
 * Reads a Streamlabs Desktop scene collection and turns it into Hydracast
 * scenes.
 *
 * Streamlabs keeps each collection as a JSON file: a list of sources with
 * their settings, and for every scene a list of items - which source, where,
 * at what scale, cropped how. This file is the translation between the two
 * models, free of Electron and of the disk so it can be tested against a
 * collection written out by hand.
 *
 * A collection is the user's own file, but it is still read defensively:
 * every value is checked for its type before it is used, and anything this
 * version does not understand is left out and named in the report rather than
 * guessed at.
 */
import type { SourceFilter } from './filters'
import { ensureFilters } from './filters'
import type {
  AudioChannel,
  BlendMode,
  LabelKind,
  Scene,
  SceneSource,
  SceneTransition,
  SourceKind,
  StudioConfig
} from './studio'
import {
  addStinger,
  addCollectionWith,
  rescaleStudio,
  COMMON_DEFAULTS,
  DEFAULT_TRANSITION,
  ensureSceneList,
  MAX_BOOST_DB,
  MAX_CROP,
  MAX_DELAY_MS,
  MIN_SOURCE_SIZE,
  newAudioChannel,
  SOURCE_DEFAULTS,
  tidyScene
} from './studio'

export interface SlobsOptions {
  /**
   * Replace Streamlabs' alert box, chat box, event list and viewer count with
   * Hydracast's own. Off, they stay as the browser sources they are, looking
   * exactly as they did and still needing the Streamlabs account behind them.
   */
  nativeWidgets: boolean
}

/** A scene collection Streamlabs Desktop has on this PC. */
export interface SlobsCollection {
  /** The file it is in. */
  file: string
  name: string
  /** When it was last changed, ms. */
  modified: number
  scenes: number
  sources: number
  /** The one Streamlabs has open. */
  active: boolean
}

/** What an import found, for the dialog to show before and after. */
export interface SlobsReport {
  scenes: number
  sources: number
  /** Things that could not be brought over, in words: "VLC source: Intro". */
  skipped: string[]
  /** Things brought over that need a look: a display to choose, a font to install. */
  notes: string[]
}

export interface SlobsImport {
  name: string
  canvas: { width: number; height: number }
  scenes: Scene[]
  activeSceneId: string
  /** The mixer channels the collection had, for whoever decides to add them. */
  channels: AudioChannel[]
  transition: SceneTransition | null
  /** Every file the scenes and the transition point at, as Streamlabs has them. */
  files: string[]
  report: SlobsReport
}

type Json = Record<string, unknown>

const obj = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {})
const list = (value: unknown): Json[] => (Array.isArray(value) ? value.filter((v) => v && typeof v === 'object') : [])
const str = (value: unknown, fallback = ''): string => (typeof value === 'string' ? value : fallback)
const num = (value: unknown, fallback = 0): number =>
  typeof value === 'number' && Number.isFinite(value) ? value : fallback
const bool = (value: unknown, fallback = false): boolean => (typeof value === 'boolean' ? value : fallback)
const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value))

/** OBS keeps a colour as one number, blue at the top: 0xAABBGGRR. */
export function obsColor(value: unknown, fallback = '#ffffff'): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  const c = value >>> 0
  const hex = (n: number): string => (n & 0xff).toString(16).padStart(2, '0')
  return `#${hex(c)}${hex(c >> 8)}${hex(c >> 16)}`
}

/** "Title:WindowClass:program.exe" is how OBS names a window; the title is what can be matched. */
const windowTitle = (value: unknown): string => {
  const parts = str(value).split(':')
  // A title may itself contain colons; the last two parts are the class and the program.
  return parts.length >= 3 ? parts.slice(0, -2).join(':').replace(/#3A/g, ':') : str(value)
}

const BLENDS: BlendMode[] = ['normal', 'add', 'difference', 'screen', 'multiply', 'lighten', 'darken']

const STREAM_LABELS: Record<string, LabelKind> = {
  most_recent_follower: 'follow',
  most_recent_subscriber: 'subscription',
  most_recent_resubscriber: 'subscription',
  most_recent_gifter: 'gift',
  most_recent_cheerer: 'cheer',
  most_recent_donator: 'donation',
  most_recent_raider: 'raid'
}

/** Streamlabs' widget numbers for the four Hydracast has an equivalent of. */
const NATIVE_WIDGETS: Record<number, SourceKind> = { 0: 'alert', 6: 'chat', 7: 'events', 9: 'viewers' }

const TYPE_NAMES: Record<string, string> = {
  vlc_source: 'VLC source',
  ndi_source: 'NDI source',
  openvr_capture: 'VR capture',
  screen_capture: 'Screen capture',
  mediasoupconnector: 'Collab cam',
  smart_browser_source: 'Reactive browser source'
}

/** A scene item's place, as Streamlabs keeps it. */
interface Placement {
  x: number
  y: number
  scaleX: number
  scaleY: number
  cropLeft: number
  cropTop: number
  cropRight: number
  cropBottom: number
  rotation: number
}

/**
 * Where a source lands given the size of its content. Streamlabs scales the
 * content and crops it in its own pixels; Hydracast keeps a box and crops by
 * share - and turns a source about its centre, where Streamlabs turns it
 * about its top-left corner.
 */
export function placeContent(
  place: Placement,
  natural: { width: number; height: number }
): Pick<SceneSource, 'x' | 'y' | 'width' | 'height' | 'cropLeft' | 'cropTop' | 'cropRight' | 'cropBottom' | 'stretch'> {
  const w = Math.max(1, natural.width)
  const h = Math.max(1, natural.height)
  const share = (px: number, size: number): number => clamp(px / size, 0, MAX_CROP)
  let cropLeft = share(place.cropLeft, w)
  let cropRight = share(place.cropRight, w)
  let cropTop = share(place.cropTop, h)
  let cropBottom = share(place.cropBottom, h)
  if (cropLeft + cropRight > MAX_CROP) cropRight = Math.max(0, MAX_CROP - cropLeft)
  if (cropTop + cropBottom > MAX_CROP) cropBottom = Math.max(0, MAX_CROP - cropTop)

  const width = Math.max(MIN_SOURCE_SIZE, w * (1 - cropLeft - cropRight) * Math.abs(place.scaleX))
  const height = Math.max(MIN_SOURCE_SIZE, h * (1 - cropTop - cropBottom) * Math.abs(place.scaleY))
  let { x, y } = place
  if (place.rotation) {
    const a = (place.rotation * Math.PI) / 180
    // The centre, carried round the corner Streamlabs turned it about.
    const cx = x + (width / 2) * Math.cos(a) - (height / 2) * Math.sin(a)
    const cy = y + (width / 2) * Math.sin(a) + (height / 2) * Math.cos(a)
    x = cx - width / 2
    y = cy - height / 2
  }
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
    cropLeft,
    cropTop,
    cropRight,
    cropBottom,
    // Scaled more one way than the other, the picture has lost its own shape.
    stretch: Math.abs(Math.abs(place.scaleX) - Math.abs(place.scaleY)) > 0.01
  }
}

/**
 * Finishes placing an imported source once the size of its content is known -
 * a video has to be opened, a window found, before that can be said. Text is
 * the other way round: its height was known, and its width follows its words.
 */
export function resolveImportFit(
  source: SceneSource,
  natural: { width: number; height: number }
): Partial<SceneSource> {
  const fit = source.importFit
  if (!fit) return {}
  if (fit.textHeight) {
    const height = Math.max(MIN_SOURCE_SIZE, Math.round(fit.textHeight))
    return {
      height,
      width: Math.max(MIN_SOURCE_SIZE, Math.round((height * natural.width) / Math.max(1, natural.height))),
      importFit: undefined
    }
  }
  const rotation = source.rotation ?? 0
  // Upright, it stays wherever it has been dragged to since; turned, its place
  // depends on its size, so it is worked out again from where Streamlabs had it.
  const origin = rotation ? { x: fit.x, y: fit.y } : { x: source.x, y: source.y }
  return {
    ...placeContent({ ...fit, ...origin, rotation }, natural),
    importFit: undefined
  }
}

const base = (id: string, kind: SourceKind, name: string): SceneSource => ({
  ...COMMON_DEFAULTS,
  ...structuredClone(SOURCE_DEFAULTS[kind]),
  id,
  kind,
  name: name.slice(0, 80) || kind,
  visible: true,
  locked: false,
  opacity: 1,
  x: 0,
  y: 0,
  width: 320,
  height: 180
})

/** The video filters Streamlabs and Hydracast both have, translated. */
function videoFilters(
  raw: Json[],
  makeId: () => string,
  label: string,
  skipped: string[]
): { filters: SourceFilter[]; opacity: number; crop: Partial<Placement> } {
  const out: Partial<SourceFilter>[] = []
  let opacity = 1
  const crop: Partial<Placement> = {}
  for (const filter of raw) {
    const type = str(filter.type)
    const s = obj(filter.settings)
    const common = { id: makeId(), name: str(filter.name).slice(0, 60), enabled: bool(filter.enabled, true) }
    if (type === 'chroma_key_filter' || type === 'chroma_key_filter_v2') {
      const key = str(s.key_color_type, 'green')
      out.push({
        ...common,
        kind: 'chroma',
        keyColor: key === 'blue' ? '#0000ff' : key === 'magenta' ? '#ff00ff' : key === 'custom' ? obsColor(s.key_color, '#00ff00') : '#00ff00',
        similarity: clamp(num(s.similarity, 400) / 1000, 0, 1),
        smoothness: clamp(num(s.smoothness, 80) / 1000, 0, 1),
        spill: clamp(num(s.spill, 100) / 1000, 0, 1)
      })
    } else if (type === 'color_filter' || type === 'color_filter_v2') {
      // v1 keeps saturation and contrast on wider scales than v2 does.
      const v2 = type === 'color_filter_v2'
      out.push({
        ...common,
        kind: 'color',
        brightness: clamp(num(s.brightness), -1, 1),
        contrast: clamp(num(s.contrast) / (v2 ? 4 : 2), -1, 1),
        saturation: clamp(num(s.saturation) / (v2 ? 5 : 1), -1, 1),
        hue: clamp(num(s.hue_shift), -180, 180)
      })
      const o = num(s.opacity, v2 ? 1 : 100)
      opacity *= clamp(v2 ? o : o / 100, 0, 1)
    } else if (type === 'scroll_filter') {
      out.push({ ...common, kind: 'scroll', speedX: clamp(num(s.speed_x), -500, 500), speedY: clamp(num(s.speed_y), -500, 500) })
    } else if (type === 'crop_filter' && bool(s.relative, true)) {
      crop.cropLeft = (crop.cropLeft ?? 0) + Math.max(0, num(s.left))
      crop.cropTop = (crop.cropTop ?? 0) + Math.max(0, num(s.top))
      crop.cropRight = (crop.cropRight ?? 0) + Math.max(0, num(s.right))
      crop.cropBottom = (crop.cropBottom ?? 0) + Math.max(0, num(s.bottom))
    } else if (type) {
      skipped.push(`Filter "${str(filter.name) || type}" on ${label}`)
    }
  }
  return { filters: ensureFilters(out), opacity, crop }
}

/** The program an application audio capture or a window capture is set to, as `Discord.exe`. */
export const windowProgram = (value: unknown): string => {
  const parts = str(value).split(':')
  const exe = parts.length >= 3 ? parts[parts.length - 1].replace(/#3A/g, ':') : ''
  return /^[^\\/:*?"<>|\r\n\t]+\.exe$/i.test(exe) ? exe : ''
}

/**
 * A Streamlabs audio source as a strip on the mixer: a device, one program
 * (`kind` app), or the sound of a game capture (`kind` game).
 */
function audioChannel(source: Json, makeId: () => string, as?: 'game'): AudioChannel {
  const type = str(source.type)
  const kind = as ?? (type === 'wasapi_input_capture' ? 'input' : type === 'wasapi_process_output_capture' ? 'app' : 'output')
  const exe = kind === 'app' ? windowProgram(obj(source.settings).window) : ''
  const channel = newAudioChannel(makeId(), kind, { id: exe, name: exe ? exe.replace(/\.exe$/i, '') : '' })
  const sync = obj(source.syncOffset)
  const monitoring = num(source.monitoringType)
  channel.name = str(source.name).slice(0, 60) || channel.name
  channel.volume = clamp(num(source.volume, 1), 0, 1)
  channel.muted = bool(source.muted)
  channel.mono = bool(source.forceMono)
  channel.delayMs = clamp(Math.round(num(sync.sec) * 1000 + num(sync.nsec) / 1e6), 0, MAX_DELAY_MS)
  channel.monitor = monitoring === 1 ? 'monitor' : monitoring === 2 ? 'both' : 'off'
  for (const filter of list(obj(source.filters).items)) {
    if (!bool(filter.enabled, true)) continue
    const s = obj(filter.settings)
    switch (str(filter.type)) {
      case 'gain_filter':
        channel.boostDb = clamp(Math.round(num(s.db)), 0, MAX_BOOST_DB)
        break
      case 'noise_gate_filter':
        channel.gate = true
        channel.gateThreshold = clamp(Math.round(num(s.open_threshold, -26)), -80, 0)
        break
      case 'compressor_filter':
        channel.compressor = true
        channel.compressorThreshold = clamp(Math.round(num(s.threshold, -18)), -60, 0)
        channel.compressorRatio = clamp(num(s.ratio, 10), 1, 20)
        break
      case 'noise_suppress_filter':
      case 'noise_suppress_filter_v2':
        channel.noiseSuppression = kind === 'input'
        break
    }
  }
  return channel
}

function convertTransition(root: Json, files: string[]): SceneTransition | null {
  const node = obj(root.transitions)
  const all = list(node.transitions)
  const chosen = all.find((t) => str(t.id) === str(node.defaultTransitionId)) ?? all[0]
  if (!chosen) return null
  const type = str(chosen.type)
  const settings = obj(chosen.settings)
  const durationMs = clamp(Math.round(num(chosen.duration, 300)), 50, 5000)
  const kind: SceneTransition['kind'] =
    type === 'obs_stinger_transition'
      ? 'stinger'
      : type === 'cut_transition'
        ? 'cut'
        : type === 'slide_transition' || type === 'swipe_transition'
          ? 'slide-left'
          : 'fade'
  if (kind === 'stinger') {
    const path = str(settings.path)
    if (!path) return null
    files.push(path)
    // A cut point given as a frame number cannot be turned into a time without the video.
    const cutMs = num(settings.tp_type) === 0 ? clamp(Math.round(num(settings.transition_point, 500)), 0, 60000) : 500
    // OBS's monitoring: 0 off, 1 monitor only, 2 monitor and output.
    const monitoring = num(settings.audio_monitoring)
    const monitor = monitoring === 1 ? 'monitor' : monitoring === 2 ? 'both' : 'off'
    return { ...DEFAULT_TRANSITION, kind, path, cutMs, durationMs, monitor }
  }
  return { ...DEFAULT_TRANSITION, kind, durationMs }
}

/** True when something read from a file has the outline of a Streamlabs collection. */
export function isSlobsCollection(raw: unknown): boolean {
  const root = obj(raw)
  return Array.isArray(obj(root.sources).items) && Array.isArray(obj(root.scenes).items)
}

/** How many scenes and sources a collection holds, for listing it. */
export function slobsSummary(raw: unknown): { scenes: number; sources: number } {
  const root = obj(raw)
  return { scenes: list(obj(root.scenes).items).length, sources: list(obj(root.sources).items).length }
}

/**
 * Converts a collection. The scenes keep Streamlabs' own canvas size; fitting
 * them to Hydracast's is the caller's to do, as it is for a pack.
 */
export function convertSlobs(raw: unknown, name: string, options: SlobsOptions, makeId: () => string): SlobsImport {
  const root = obj(raw)
  const resolution = obj(obj(root.baseResolutions).horizontal)
  const fallback = obj(root.baseResolution)
  const canvas = {
    width: clamp(Math.round(num(resolution.baseWidth, num(fallback.baseWidth, 1920))), 160, 3840),
    height: clamp(Math.round(num(resolution.baseHeight, num(fallback.baseHeight, 1080))), 90, 3840)
  }
  const sources = new Map(list(obj(root.sources).items).map((s) => [str(s.id), s]))
  const rawScenes = list(obj(root.scenes).items)
  const sceneIds = new Map(rawScenes.map((s) => [str(s.id), makeId()]))

  const files: string[] = []
  const skipped = new Set<string>()
  const notes = new Set<string>()
  const fonts = new Set<string>()
  let count = 0

  /** One scene item, as a Hydracast source, or null when it has no equivalent. */
  const convertItem = (item: Json): SceneSource | null => {
    const source = sources.get(str(item.sourceId))
    if (!source) return null
    const type = str(source.type)
    const settings = obj(source.settings)
    const label = `"${str(source.name)}"`
    // Audio lives on the mixer, not in a scene.
    if (type.startsWith('wasapi_')) return null

    const crop = obj(item.crop)
    const fx = videoFilters(list(obj(source.filters).items), makeId, label, [])
    const place: Placement = {
      x: num(item.x),
      y: num(item.y),
      scaleX: num(item.scaleX, 1) || 1,
      scaleY: num(item.scaleY, 1) || 1,
      cropLeft: Math.max(0, num(crop.left)) + (fx.crop.cropLeft ?? 0),
      cropTop: Math.max(0, num(crop.top)) + (fx.crop.cropTop ?? 0),
      cropRight: Math.max(0, num(crop.right)) + (fx.crop.cropRight ?? 0),
      cropBottom: Math.max(0, num(crop.bottom)) + (fx.crop.cropBottom ?? 0),
      rotation: num(item.rotation)
    }
    const { rotation: _turned, ...fit } = place

    /** For content whose size is in the file: placed for good, here and now. */
    const sized = (out: SceneSource, width: number, height: number): SceneSource =>
      Object.assign(out, placeContent(place, { width, height }))
    /** For content that has to be opened first: a likely place now, the true one later. */
    const later = (out: SceneSource, width: number, height: number): SceneSource =>
      Object.assign(sized(out, width, height), { importFit: fit })

    const id = makeId()
    let out: SceneSource | null = null
    switch (type) {
      case 'ffmpeg_source': {
        const file = bool(settings.is_local_file, true) ? str(settings.local_file) : ''
        if (!file) {
          skipped.add(`Media source ${label}: it plays from the network, not from a file`)
          return null
        }
        files.push(file)
        out = later(base(id, 'media', str(source.name)), canvas.width, canvas.height)
        Object.assign(out, {
          path: file,
          loop: bool(settings.looping),
          restartOnActivate: bool(settings.restart_on_activate, true),
          hideWhenDone: bool(settings.clear_on_media_end, true),
          speed: clamp(num(settings.speed_percent, 100) / 100, 0.25, 2),
          volume: clamp(num(source.volume, 1), 0, 1),
          muted: bool(source.muted),
          mono: bool(source.forceMono),
          monitor: num(source.monitoringType) === 1 ? 'monitor' : num(source.monitoringType) === 2 ? 'both' : 'off'
        })
        break
      }
      case 'image_source': {
        const file = str(settings.file)
        if (file) files.push(file)
        out = later(base(id, 'image', str(source.name)), 512, 512)
        out.path = file
        break
      }
      case 'slideshow': {
        const paths = list(settings.files).map((f) => str(f.value)).filter(Boolean)
        files.push(...paths)
        out = later(base(id, 'slideshow', str(source.name)), canvas.width, canvas.height)
        Object.assign(out, {
          paths,
          slideMs: clamp(num(settings.slide_time, 8000), 500, 60000),
          transition: str(settings.transition) === 'cut' ? 'cut' : 'fade',
          transitionMs: clamp(num(settings.transition_speed, 700), 100, 3000),
          loop: bool(settings.loop, true),
          shuffle: bool(settings.randomize)
        })
        break
      }
      case 'color_source':
      case 'color_source_v2':
      case 'color_source_v3':
        out = sized(base(id, 'color', str(source.name)), num(settings.width, 400), num(settings.height, 400))
        out.color = obsColor(settings.color, '#d1d1d1')
        break
      case 'text_gdiplus':
      case 'text_gdiplus_v2':
      case 'text_ft2_source':
      case 'text_ft2_source_v2': {
        const font = obj(settings.font)
        const flags = num(font.flags)
        const size = clamp(num(font.size, 36), 4, 800)
        const face = str(font.face, 'Arial')
        const text = str(settings.text)
        const lines = Math.max(1, text.split('\n').length)
        const height = lines * size * 1.2 * Math.abs(place.scaleY)
        const fromFile = bool(settings.read_from_file) || bool(settings.from_file)
        const file = str(settings.file) || str(settings.text_file)
        const statname = str(obj(source.propertiesManagerSettings).statname)
        const stat = str(source.propertiesManager) === 'streamlabels' ? STREAM_LABELS[statname] : undefined
        if (str(settings.custom_font) || !/^(arial|segoe ui|calibri|tahoma|verdana|impact|georgia|consolas|times new roman)$/i.test(face)) {
          fonts.add(face)
        }
        const style: Partial<SceneSource> = {
          fontFamily: face,
          bold: (flags & 1) === 1,
          italic: (flags & 2) === 2,
          color: obsColor(settings.color, '#ffffff'),
          align: str(settings.align) === 'center' ? 'center' : str(settings.align) === 'right' ? 'right' : 'left',
          valign: str(settings.valign) === 'bottom' ? 'bottom' : str(settings.valign) === 'center' ? 'middle' : 'top',
          gradient: bool(settings.gradient),
          color2: obsColor(settings.gradient_color, '#ffffff'),
          outline: bool(settings.outline) ? clamp(Math.round((num(settings.outline_size, 2) / size) * 100), 1, 20) : 0,
          outlineColor: obsColor(settings.outline_color, '#000000'),
          background: num(settings.bk_opacity) > 0,
          backgroundColor: obsColor(settings.bk_color, '#000000'),
          backgroundOpacity: clamp(num(settings.bk_opacity) / 100, 0, 1)
        }
        fx.opacity *= clamp(num(settings.opacity, 100) / 100, 0, 1)
        if (stat) {
          // A stream label changes as the stream goes on, so it gets a box of
          // a fixed size to change in, as wide as its sample text was.
          out = base(id, 'label', str(source.name))
          // Room for a longer name than the sample had, which it will be given sooner or later.
          const width = Math.max(14, text.length) * size * 0.55 * Math.abs(place.scaleX)
          Object.assign(out, style, { labelKind: stat, prefix: '' }, { x: Math.round(place.x), y: Math.round(place.y), width: Math.round(width), height: Math.round(height) })
        } else if (str(source.propertiesManager) === 'streamlabels') {
          notes.add(`Stream label ${label} shows "${statname.replace(/_/g, ' ')}", which Hydracast has no label for, so it came over as plain text`)
          out = base(id, 'text', str(source.name))
          Object.assign(out, style, { text }, { x: Math.round(place.x), y: Math.round(place.y), width: Math.round(height * 6), height: Math.round(height) })
          out.importFit = { ...fit, textHeight: height }
        } else {
          out = base(id, 'text', str(source.name))
          if (fromFile && file) files.push(file)
          Object.assign(out, style, {
            text: text || ' ',
            fromFile: fromFile && !!file,
            path: fromFile ? file : '',
            chatLines: bool(settings.chatlog) ? clamp(num(settings.chatlog_lines, 6), 1, 30) : 0
          })
          Object.assign(out, { x: Math.round(place.x), y: Math.round(place.y), width: Math.round(height * 6), height: Math.round(height) })
          // Text hugs its words: the height is known, the width follows them.
          if (!out.fromFile) out.importFit = { ...fit, textHeight: height }
        }
        break
      }
      case 'browser_source': {
        const width = clamp(num(settings.width, 800), 64, 3840)
        const height = clamp(num(settings.height, 600), 64, 2160)
        const widget = num(obj(source.propertiesManagerSettings).widgetType, -1)
        const native = str(source.propertiesManager) === 'widget' ? NATIVE_WIDGETS[widget] : undefined
        if (options.nativeWidgets && native) {
          out = base(id, native, str(source.name))
          const box = placeContent(place, { width, height })
          Object.assign(out, { x: box.x, y: box.y, width: box.width, height: box.height })
          break
        }
        const url = bool(settings.is_local_file) ? '' : str(settings.url).trim()
        if (!/^https?:\/\//i.test(url)) {
          skipped.add(`Browser source ${label}: it opens a file on this PC, which Hydracast does not`)
          return null
        }
        out = sized(base(id, 'browser', str(source.name)), width, height)
        Object.assign(out, {
          url,
          pageWidth: width,
          pageHeight: height,
          pageFps: bool(settings.fps_custom) ? clamp(num(settings.fps, 30), 1, 60) : 30,
          css: str(settings.css, String(SOURCE_DEFAULTS.browser.css ?? '')),
          refreshOnActivate: bool(settings.restart_when_active),
          muted: bool(source.muted)
        })
        break
      }
      case 'dshow_input': {
        const res = /^(\d+)x(\d+)$/.exec(str(settings.resolution) || str(settings.last_resolution))
        const width = res ? Number(res[1]) : 1280
        const height = res ? Number(res[2]) : 720
        out = (res ? sized : later)(base(id, 'camera', str(source.name)), width, height)
        Object.assign(out, {
          resolution: res && num(settings.res_type) === 1 ? `${width}x${height}` : '',
          flipV: bool(settings.flip_vertically)
        })
        notes.add(`Camera ${label} uses your default camera - choose another in its properties if that is the wrong one`)
        break
      }
      case 'window_capture':
        out = later(base(id, 'window', str(source.name)), canvas.width, canvas.height)
        out.captureName = windowTitle(settings.window)
        break
      case 'game_capture': {
        const mode = str(settings.capture_mode, 'any_fullscreen')
        out = later(base(id, 'game', str(source.name)), canvas.width, canvas.height)
        out.gameMode = mode === 'window' ? 'window' : mode === 'auto' ? 'auto' : 'fullscreen'
        if (mode === 'window') out.captureName = windowTitle(settings.window)
        break
      }
      case 'monitor_capture':
      case 'screen_capture':
        out = later(base(id, 'display', str(source.name)), canvas.width, canvas.height)
        notes.add(`Display capture ${label} needs its monitor chosen: open its properties and pick one`)
        break
      case 'scene': {
        const target = sceneIds.get(str(source.id))
        if (!target) return null
        out = sized(base(id, 'scene', str(source.name)), canvas.width, canvas.height)
        out.sceneId = target
        break
      }
      default:
        skipped.add(`${TYPE_NAMES[type] ?? type.replace(/_/g, ' ')}: ${label}`)
        return null
    }

    out.visible = bool(item.visible, true)
    out.locked = bool(item.locked)
    out.rotation = place.rotation
    out.blend = BLENDS[num(item.blendingMode)] ?? 'normal'
    out.opacity = clamp(fx.opacity, 0, 1)
    out.filters = fx.filters
    count += 1
    return out
  }

  const scenes: Scene[] = rawScenes.map((scene) => {
    const items = list(obj(scene.sceneItems).items).filter((i) => str(i.display, 'horizontal') !== 'vertical')
    const folders = items.filter((i) => str(i.sceneNodeType) === 'folder')
    const folderOf = new Map<string, string>()
    for (const folder of folders) {
      for (const child of Array.isArray(folder.childrenIds) ? folder.childrenIds : []) {
        if (typeof child === 'string') folderOf.set(child, str(folder.id))
      }
    }
    // Hydracast's folders are one level deep, so what sits in a folder within
    // a folder is counted as being in the outermost one.
    const outermost = (id: string): string | undefined => {
      let at = folderOf.get(id)
      for (let hops = 0; at && folderOf.has(at) && hops < 20; hops++) at = folderOf.get(at)
      return at
    }
    const folderIds = new Map(folders.filter((f) => !folderOf.has(str(f.id))).map((f) => [str(f.id), makeId()]))

    // Streamlabs writes a scene back-most first, which is Hydracast's order too.
    const out: SceneSource[] = []
    for (const item of items) {
      if (str(item.sceneNodeType) === 'folder') {
        const id = folderIds.get(str(item.id))
        if (id) out.push({ ...base(id, 'folder', str(item.name) || 'Folder'), width: 16, height: 16 })
        continue
      }
      const converted = convertItem(item)
      if (!converted) continue
      const parent = outermost(str(item.id))
      const group = parent ? folderIds.get(parent) : undefined
      if (group) converted.groupId = group
      out.push(converted)
    }
    return tidyScene({ id: sceneIds.get(str(scene.id))!, name: str(scene.name).slice(0, 80) || 'Scene', sources: out })
  })

  // Filters named once per source, however many scenes show it.
  for (const source of sources.values()) {
    if (str(source.type).startsWith('wasapi_')) continue
    const dropped: string[] = []
    videoFilters(list(obj(source.filters).items), makeId, `"${str(source.name)}"`, dropped)
    for (const line of dropped) skipped.add(line)
  }

  const channels = [...sources.values()]
    .filter((s) => /^wasapi_(output|input|process_output)_capture$/.test(str(s.type)))
    .filter((s) => {
      if (str(s.type) !== 'wasapi_process_output_capture' || windowProgram(obj(s.settings).window)) return true
      skipped.add(`Application audio capture "${str(s.name)}": no program chosen`)
      return false
    })
    .map((s) => audioChannel(s, makeId))
  // A game capture that records its game's sound: one strip follows whichever game is shown.
  const heardGame = [...sources.values()].find(
    (s) => str(s.type) === 'game_capture' && bool(obj(s.settings).capture_audio)
  )
  if (heardGame) {
    const game = audioChannel(heardGame, makeId, 'game')
    game.name = `${str(heardGame.name).slice(0, 54) || 'Game'} audio`
    channels.push(game)
  }
  if (channels.some((c) => c.kind === 'input' || c.kind === 'output')) {
    notes.add('Mixer channels use your default speakers and microphone - choose other devices on the mixer')
  }
  if (fonts.size) {
    notes.add(`Text uses ${[...fonts].join(', ')} - install ${fonts.size === 1 ? 'that font' : 'those fonts'} in Windows for it to look the same`)
  }

  const active = rawScenes.find((s) => bool(s.active)) ?? rawScenes[0]
  const transition = convertTransition(root, files)
  // Through the same door as a saved studio, so nothing malformed gets past.
  const safe = ensureSceneList(scenes)
  return {
    name: name.trim().slice(0, 60) || 'Streamlabs',
    canvas,
    scenes: safe,
    activeSceneId: sceneIds.get(str(active?.id)) ?? safe[0]?.id ?? '',
    channels,
    transition,
    files: [...new Set(files.filter(Boolean))],
    report: { scenes: safe.length, sources: count, skipped: [...skipped], notes: [...notes] }
  }
}

/** Points every file an import refers to at where it has been copied to. */
export function remapSlobsFiles(result: SlobsImport, copied: Record<string, string>): SlobsImport {
  const to = (file: string | undefined): string | undefined => (file ? (copied[file] ?? file) : file)
  return {
    ...result,
    scenes: result.scenes.map((scene) => ({
      ...scene,
      sources: scene.sources.map((s) => ({
        ...s,
        ...(s.path !== undefined ? { path: to(s.path) } : {}),
        ...(s.paths ? { paths: s.paths.map((p) => to(p)!) } : {})
      }))
    })),
    transition: result.transition ? { ...result.transition, path: to(result.transition.path) ?? '' } : null
  }
}

/** What of an import to take besides its scenes. */
export interface SlobsChoices {
  /** Put its speakers and microphones on the mixer, where they are not already. */
  channels: boolean
  /** Use its scene transition in place of the current one. */
  transition: boolean
}

/**
 * Adds an import to a studio as a scene collection of its own, so nothing
 * already there is touched, and switches to it. The scenes are fitted to this
 * studio's canvas the way a change of canvas size carries a studio's own.
 */
export function applySlobsImport(
  studio: StudioConfig,
  result: SlobsImport,
  choices: SlobsChoices,
  makeId: () => string
): StudioConfig {
  if (!result.scenes.length) return studio
  const fitted = rescaleStudio(
    {
      ...studio,
      width: result.canvas.width,
      height: result.canvas.height,
      scenes: result.scenes,
      collections: [],
      draft: null
    },
    studio.width,
    studio.height
  ).scenes
  // A source still waiting on its content's size is scaled by the same amount when it gets it.
  const k = Math.min(studio.width / result.canvas.width, studio.height / result.canvas.height)
  const dx = (studio.width - result.canvas.width * k) / 2
  const dy = (studio.height - result.canvas.height * k) / 2
  const scenes = fitted.map((scene) => ({
    ...scene,
    sources: scene.sources.map((s) =>
      s.importFit
        ? {
            ...s,
            importFit: {
              ...s.importFit,
              x: s.importFit.x * k + dx,
              y: s.importFit.y * k + dy,
              scaleX: s.importFit.scaleX * k,
              scaleY: s.importFit.scaleY * k,
              ...(s.importFit.textHeight ? { textHeight: s.importFit.textHeight * k } : {})
            }
          }
        : s
    )
  }))

  let next = addCollectionWith(studio, makeId(), result.name, scenes, result.activeSceneId)
  if (choices.channels) {
    const have = next.audio.channels
    // Streamlabs' devices all arrive as "the default one", so one of each kind
    // is enough; programs are one each, and the game strip is one at most.
    const same = (a: AudioChannel, b: AudioChannel): boolean =>
      a.kind === b.kind && (a.kind === 'game' || a.deviceId.toLowerCase() === b.deviceId.toLowerCase())
    const fresh = result.channels.filter(
      (c, i, all) => !have.some((h) => same(h, c)) && all.findIndex((o) => same(o, c)) === i
    )
    next = { ...next, audio: { ...next.audio, channels: [...have, ...fresh] } }
  }
  if (choices.transition && result.transition) next = { ...next, transition: result.transition }
  // Its stinger is remembered either way, to be chosen later.
  if (result.transition?.kind === 'stinger') next = addStinger(next, result.transition, result.name)
  return next
}
