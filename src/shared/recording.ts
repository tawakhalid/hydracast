/**
 * Recording to disk and the replay buffer.
 *
 * Both take the stream from the local ingest - the same thing the relays send
 * out - and copy it without re-encoding, so recording costs no more CPU or GPU
 * than streaming alone and works whether the picture comes from the built-in
 * studio or from Streamlabs or OBS publishing in.
 *
 * What is here is free of Electron and of processes, so it can be tested: the
 * ffmpeg arguments, the file names, and which replay segments to keep.
 */

export type RecordingFormat = 'mkv' | 'mp4' | 'mov' | 'flv'

export const RECORDING_FORMATS: { value: RecordingFormat; label: string; hint: string }[] = [
  { value: 'mkv', label: 'MKV', hint: 'Safest: the file is whole even if the PC crashes mid-recording' },
  { value: 'mp4', label: 'MP4', hint: 'Opens everywhere; written in fragments so a crash loses little' },
  { value: 'mov', label: 'MOV', hint: 'For editors that prefer it' },
  { value: 'flv', label: 'FLV', hint: 'The stream exactly as it is sent' }
]

export interface RecordingSettings {
  /** Folder recordings and replays are written to. Empty = Videos\Hydracast. */
  folder: string
  format: RecordingFormat
  /** How much the replay buffer holds, seconds. */
  replaySeconds: number
  /** Start recording whenever a broadcast starts, and stop with it. */
  recordWithStream: boolean
  /** Keep the replay buffer running whenever a broadcast is. */
  replayWithStream: boolean
}

export const DEFAULT_RECORDING: RecordingSettings = {
  folder: '',
  format: 'mkv',
  replaySeconds: 30,
  recordWithStream: false,
  replayWithStream: false
}

export const MIN_REPLAY_SECONDS = 5
export const MAX_REPLAY_SECONDS = 600

export function ensureRecording(raw: Partial<RecordingSettings> | undefined): RecordingSettings {
  const base = DEFAULT_RECORDING
  const seconds = Number(raw?.replaySeconds)
  return {
    folder: typeof raw?.folder === 'string' ? raw.folder : base.folder,
    format: RECORDING_FORMATS.some((f) => f.value === raw?.format) ? raw!.format! : base.format,
    replaySeconds: Number.isFinite(seconds)
      ? Math.min(MAX_REPLAY_SECONDS, Math.max(MIN_REPLAY_SECONDS, Math.round(seconds)))
      : base.replaySeconds,
    recordWithStream: !!raw?.recordWithStream,
    replayWithStream: !!raw?.replayWithStream
  }
}

/** What the main process reports about the two outputs. */
export interface RecordingState {
  recording: boolean
  /** The file being written, while recording. */
  file: string
  recordingStartedAt: number | null
  replayActive: boolean
  /** The last thing that went wrong, for the button's tooltip. Empty when fine. */
  error: string
}

export const IDLE_RECORDING: RecordingState = {
  recording: false,
  file: '',
  recordingStartedAt: null,
  replayActive: false,
  error: ''
}

const two = (n: number): string => String(n).padStart(2, '0')

/** "2026-10-02 19-44-05": sorts by time and is a legal file name everywhere. */
export function stamp(date: Date): string {
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}-${two(
    date.getMinutes()
  )}-${two(date.getSeconds())}`
}

export function recordingName(date: Date, format: RecordingFormat, part = 1): string {
  return `${stamp(date)}${part > 1 ? ` part ${part}` : ''}.${format}`
}

export function replayName(date: Date, format: RecordingFormat): string {
  // A replay is cut from MPEG-TS pieces, which FLV cannot be made from.
  return `Replay ${stamp(date)}.${format === 'flv' ? 'mp4' : format}`
}

/** The container options that make a file survive being cut short. */
function containerArgs(format: RecordingFormat): string[] {
  switch (format) {
    case 'mp4':
    case 'mov':
      // Without fragments the index is written last, and a recording that
      // never got to write it cannot be opened at all.
      return ['-movflags', 'frag_keyframe+empty_moov+default_base_moof', '-f', format]
    case 'flv':
      return ['-f', 'flv']
    default:
      return ['-f', 'matroska']
  }
}

/** Copies the ingest's stream into a file until told to stop. */
export function recordArgs(sourceUrl: string, file: string, format: RecordingFormat): string[] {
  return [
    '-hide_banner',
    '-loglevel',
    'warning',
    '-rw_timeout',
    '10000000',
    '-i',
    sourceUrl,
    '-map',
    '0',
    '-c',
    'copy',
    ...containerArgs(format),
    '-y',
    file
  ]
}

/** Seconds of stream in each piece the replay buffer keeps. */
export const REPLAY_SEGMENT_SECONDS = 2

/** How many pieces cover `seconds`, with room for the one still being written. */
export function replaySegmentCount(seconds: number): number {
  return Math.ceil(seconds / REPLAY_SEGMENT_SECONDS) + 2
}

/**
 * Keeps the last stretch of the stream on disk as a ring of short pieces. The
 * names wrap round, so the folder never grows past what the buffer holds.
 */
export function replayArgs(sourceUrl: string, pattern: string, seconds: number): string[] {
  return [
    '-hide_banner',
    '-loglevel',
    'warning',
    '-rw_timeout',
    '10000000',
    '-i',
    sourceUrl,
    '-map',
    '0',
    '-c',
    'copy',
    '-f',
    'segment',
    '-segment_time',
    String(REPLAY_SEGMENT_SECONDS),
    '-segment_wrap',
    String(replaySegmentCount(seconds)),
    '-segment_format',
    'mpegts',
    '-y',
    pattern
  ]
}

export interface ReplaySegment {
  file: string
  /** When it was last written to, ms. */
  modified: number
  size: number
}

/**
 * The pieces a saved replay is made of, oldest first: the newest ones, enough
 * of them to cover the buffer. Because the names wrap, age is told by when
 * each was written, never by its name.
 */
export function replaySegments(segments: ReplaySegment[], seconds: number): ReplaySegment[] {
  const usable = segments.filter((s) => s.size > 0).sort((a, b) => a.modified - b.modified)
  // The piece being written counts for part of its length, so one extra is taken.
  return usable.slice(-(Math.ceil(seconds / REPLAY_SEGMENT_SECONDS) + 1))
}

/** The list file ffmpeg's concat reader wants, with paths quoted its way. */
export function concatList(files: string[]): string {
  return files.map((file) => `file '${file.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n') + '\n'
}

/** Joins replay pieces into one file. */
export function concatArgs(listFile: string, out: string, format: RecordingFormat): string[] {
  const container =
    format === 'mkv' ? ['-f', 'matroska'] : ['-movflags', '+faststart', '-f', format === 'mov' ? 'mov' : 'mp4']
  return [
    '-hide_banner',
    '-loglevel',
    'warning',
    '-f',
    'concat',
    '-safe',
    '0',
    '-i',
    listFile,
    '-c',
    'copy',
    // AAC arrives in MPEG-TS with its headers attached; MP4 wants them removed.
    ...(format === 'mkv' ? [] : ['-bsf:a', 'aac_adtstoasc']),
    ...container,
    '-y',
    out
  ]
}

/* ------------------------------------------------------------- hotkeys ---*/

/** What a hotkey can do. Scenes and mixer channels are added to these by id. */
export const HOTKEY_ACTIONS: { id: string; label: string }[] = [
  { id: 'live', label: 'Go live / end the stream' },
  { id: 'record', label: 'Start / stop recording' },
  { id: 'replay', label: 'Start / stop the replay buffer' },
  { id: 'save-replay', label: 'Save a replay' },
  { id: 'studio-mode', label: 'Switch between Live and Studio mode' },
  { id: 'push', label: 'Push the studio scenes live' }
]

export const sceneHotkey = (sceneId: string): string => `scene:${sceneId}`
export const muteHotkey = (channelId: string): string => `mute:${channelId}`

const MODIFIERS = ['Ctrl', 'Alt', 'Shift', 'Super']

/**
 * The accelerator a key press spells, as Electron writes them - "Ctrl+Shift+F9"
 * - or null while only modifiers are down. A hotkey works with the app in the
 * background, behind a game, so a bare letter is refused: it would swallow
 * that letter everywhere on the PC.
 */
export function acceleratorOf(e: {
  key: string
  code: string
  ctrlKey: boolean
  altKey: boolean
  shiftKey: boolean
  metaKey: boolean
}): string | null {
  const mods: string[] = []
  if (e.ctrlKey) mods.push('Ctrl')
  if (e.altKey) mods.push('Alt')
  if (e.shiftKey) mods.push('Shift')
  if (e.metaKey) mods.push('Super')

  let key = ''
  const code = e.code
  if (/^Key[A-Z]$/.test(code)) key = code.slice(3)
  else if (/^Digit\d$/.test(code)) key = code.slice(5)
  else if (/^F\d{1,2}$/.test(code)) key = code
  else if (/^Numpad\d$/.test(code)) key = `num${code.slice(6)}`
  else {
    const named: Record<string, string> = {
      Space: 'Space',
      Enter: 'Return',
      Tab: 'Tab',
      Backspace: 'Backspace',
      Delete: 'Delete',
      Insert: 'Insert',
      Home: 'Home',
      End: 'End',
      PageUp: 'PageUp',
      PageDown: 'PageDown',
      ArrowUp: 'Up',
      ArrowDown: 'Down',
      ArrowLeft: 'Left',
      ArrowRight: 'Right',
      Minus: '-',
      Equal: '=',
      BracketLeft: '[',
      BracketRight: ']',
      Semicolon: ';',
      Quote: "'",
      Comma: ',',
      Period: '.',
      Slash: '/',
      Backslash: '\\',
      Backquote: '`',
      NumpadAdd: 'numadd',
      NumpadSubtract: 'numsub',
      NumpadMultiply: 'nummult',
      NumpadDivide: 'numdiv',
      NumpadDecimal: 'numdec'
    }
    key = named[code] ?? ''
  }
  if (!key) return null
  const functionKey = /^F\d{1,2}$/.test(key)
  // Function keys and the number pad are safe alone; anything else needs Ctrl or Alt.
  if (!functionKey && !key.startsWith('num') && !e.ctrlKey && !e.altKey && !e.metaKey) return null
  return [...mods, key].join('+')
}

/** Keeps of a saved hotkey map only strings that look like accelerators. */
export function ensureHotkeys(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {}
  if (!raw || typeof raw !== 'object') return out
  for (const [action, accelerator] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof accelerator !== 'string' || !accelerator || accelerator.length > 40) continue
    if (!/^[\w:.-]{1,80}$/.test(action)) continue
    const parts = accelerator.split('+')
    if (parts.slice(0, -1).every((p) => MODIFIERS.includes(p))) out[action] = accelerator
  }
  return out
}
