/**
 * The settings each kind of source exposes, as data.
 *
 * The properties dialog is drawn from these lists rather than written out per
 * kind, so adding a setting is one line here and the dialog, the defaults and
 * the migration all follow. Only settings that change what goes on stream are
 * listed - there is deliberately nothing here that the compositor ignores.
 */
import type { SceneSource, SourceKind } from './studio'
import { ANIMATIONS, TEXT_EFFECTS } from './studio'

export type FieldType =
  | 'text'
  | 'textarea'
  | 'url'
  | 'number'
  | 'range'
  | 'color'
  | 'toggle'
  | 'select'
  | 'multi'
  | 'file'
  | 'files'
  | 'capture'
  | 'device'
  | 'scene'
  | 'font'

export interface FieldOption {
  value: string | number
  label: string
}

export interface SourceField {
  key: keyof SceneSource
  label: string
  type: FieldType
  options?: FieldOption[]
  min?: number
  max?: number
  step?: number
  /** Shown after a range value, e.g. "%" or "s". */
  unit?: string
  /** Multiplies a stored value for display: 100 turns 0-1 into a percentage. */
  scale?: number
  /**
   * `capture`: display or window. `device`: videoinput. `file`/`files`: image,
   * media, text, visual (an image or a video) or sound.
   */
  of?: string
  hint?: string
  /** The field is only relevant - and only drawn - when this holds. */
  showIf?: (source: SceneSource) => boolean
  /** Sits beside its neighbour instead of taking a full row. */
  half?: boolean
}

const volume: SourceField[] = [
  { key: 'volume', label: 'Volume', type: 'range', min: 0, max: 1, step: 0.01, scale: 100, unit: '%' },
  { key: 'muted', label: 'Muted', type: 'toggle' }
]

const flip: SourceField[] = [
  { key: 'flipH', label: 'Flip horizontally', type: 'toggle', half: true },
  { key: 'flipV', label: 'Flip vertically', type: 'toggle', half: true }
]

/** The look of anything drawn as text. */
const textStyle: SourceField[] = [
  { key: 'fontFamily', label: 'Font', type: 'font', half: true },
  {
    key: 'align',
    label: 'Alignment',
    type: 'select',
    half: true,
    options: [
      { value: 'left', label: 'Left' },
      { value: 'center', label: 'Centre' },
      { value: 'right', label: 'Right' }
    ]
  },
  {
    key: 'valign',
    label: 'Vertical alignment',
    type: 'select',
    half: true,
    options: [
      { value: 'top', label: 'Top' },
      { value: 'middle', label: 'Middle' },
      { value: 'bottom', label: 'Bottom' }
    ],
    // Text that hugs its box has no room to sit anywhere else in it.
    showIf: (s) => s.kind !== 'text' || !!s.fromFile
  },
  { key: 'bold', label: 'Bold', type: 'toggle', half: true },
  { key: 'italic', label: 'Italic', type: 'toggle', half: true },
  { key: 'uppercase', label: 'Uppercase', type: 'toggle', half: true },
  { key: 'color', label: 'Colour', type: 'color', half: true },
  { key: 'gradient', label: 'Gradient', type: 'toggle', half: true },
  { key: 'color2', label: 'Gradient colour', type: 'color', half: true, showIf: (s) => !!s.gradient },
  { key: 'outline', label: 'Outline', type: 'range', min: 0, max: 20, step: 1, unit: '%', half: true },
  {
    key: 'outlineColor',
    label: 'Outline colour',
    type: 'color',
    half: true,
    showIf: (s) => (s.outline ?? 0) > 0
  },
  { key: 'background', label: 'Background', type: 'toggle', half: true },
  {
    key: 'backgroundColor',
    label: 'Background colour',
    type: 'color',
    half: true,
    showIf: (s) => !!s.background
  },
  {
    key: 'backgroundOpacity',
    label: 'Background opacity',
    type: 'range',
    min: 0,
    max: 1,
    step: 0.01,
    scale: 100,
    unit: '%',
    showIf: (s) => !!s.background
  }
]

/** Settings shared by the two scrolling widgets. */
const feed: SourceField[] = [
  { key: 'fontSize', label: 'Text size', type: 'range', min: 14, max: 96, step: 1, unit: 'px' },
  {
    key: 'fadeAfter',
    label: 'Hide lines after',
    type: 'range',
    min: 0,
    max: 120,
    step: 1,
    unit: 's',
    hint: '0 keeps each line until newer ones push it off.'
  },
  { key: 'showPlatform', label: 'Show the platform name', type: 'toggle' },
  ...textStyle.filter(
    (f) => f.key !== 'align' && f.key !== 'valign' && f.key !== 'gradient' && f.key !== 'color2'
  )
]

const animationMs: SourceField = {
  key: 'animMs',
  label: 'Animation length',
  type: 'range',
  min: 100,
  max: 2000,
  step: 50,
  scale: 0.001,
  unit: 's'
}

/**
 * What every visual source has besides its own settings: how it arrives when
 * it is shown or its scene goes on air, and how it leaves when it is hidden.
 */
export const ANIMATION_FIELDS: SourceField[] = [
  { key: 'enter', label: 'Appears with', type: 'select', options: ANIMATIONS, half: true },
  { key: 'exit', label: 'Leaves with', type: 'select', options: ANIMATIONS, half: true },
  { ...animationMs, showIf: (s) => (s.enter ?? 'none') !== 'none' || (s.exit ?? 'none') !== 'none' }
]

const captureWindow = (showIf?: SourceField['showIf']): SourceField => ({
  key: 'captureId',
  label: 'Window',
  type: 'capture',
  of: 'window',
  showIf
})

export const SOURCE_FIELDS: Record<SourceKind, SourceField[]> = {
  display: [{ key: 'captureId', label: 'Display', type: 'capture', of: 'display' }],

  window: [captureWindow()],

  game: [
    {
      key: 'gameMode',
      label: 'Mode',
      type: 'select',
      options: [
        { value: 'auto', label: 'Auto - lock on to the game, keep it when you tab out' },
        { value: 'fullscreen', label: 'Capture any fullscreen application' },
        { value: 'window', label: 'Capture specific window' }
      ],
      hint: 'Auto locks on to the game it recognises (or, failing that, the window filling the screen) and stays on it while you use other windows. It moves only when another game comes to the front. Fullscreen follows whatever fills the screen.'
    },
    captureWindow((s) => s.gameMode === 'window')
  ],

  camera: [
    { key: 'deviceId', label: 'Device', type: 'device', of: 'videoinput' },
    {
      key: 'resolution',
      label: 'Resolution',
      type: 'select',
      half: true,
      options: [
        { value: '', label: 'Device default' },
        { value: '3840x2160', label: '3840x2160' },
        { value: '2560x1440', label: '2560x1440' },
        { value: '1920x1080', label: '1920x1080' },
        { value: '1280x720', label: '1280x720' },
        { value: '960x540', label: '960x540' },
        { value: '640x480', label: '640x480' }
      ]
    },
    {
      key: 'cameraFps',
      label: 'Frame rate',
      type: 'select',
      half: true,
      options: [
        { value: 0, label: 'Match the canvas' },
        { value: 60, label: '60 fps' },
        { value: 30, label: '30 fps' },
        { value: 24, label: '24 fps' },
        { value: 15, label: '15 fps' }
      ]
    },
    ...flip
  ],

  image: [{ key: 'path', label: 'Image file', type: 'file', of: 'image' }, ...flip],

  slideshow: [
    { key: 'paths', label: 'Images', type: 'files', of: 'image' },
    {
      key: 'slideMs',
      label: 'Time per slide',
      type: 'range',
      min: 500,
      max: 60000,
      step: 500,
      scale: 0.001,
      unit: 's'
    },
    {
      key: 'transition',
      label: 'Transition',
      type: 'select',
      half: true,
      options: [
        { value: 'fade', label: 'Fade' },
        { value: 'cut', label: 'Cut' }
      ]
    },
    {
      key: 'transitionMs',
      label: 'Transition speed',
      type: 'range',
      min: 100,
      max: 3000,
      step: 100,
      scale: 0.001,
      unit: 's',
      half: true,
      showIf: (s) => s.transition !== 'cut'
    },
    { key: 'loop', label: 'Loop', type: 'toggle', half: true },
    { key: 'shuffle', label: 'Randomise the order', type: 'toggle', half: true },
    {
      key: 'hideWhenDone',
      label: 'Hide after the last slide',
      type: 'toggle',
      showIf: (s) => s.loop === false
    }
  ],

  media: [
    { key: 'path', label: 'Media file', type: 'file', of: 'media' },
    { key: 'loop', label: 'Loop', type: 'toggle', half: true },
    {
      key: 'restartOnActivate',
      label: 'Restart when the scene is shown',
      type: 'toggle',
      half: true
    },
    {
      key: 'hideWhenDone',
      label: 'Show nothing when playback ends',
      type: 'toggle',
      showIf: (s) => s.loop === false
    },
    {
      key: 'speed',
      label: 'Speed',
      type: 'range',
      min: 0.25,
      max: 2,
      step: 0.05,
      scale: 100,
      unit: '%'
    },
    ...volume,
    ...flip
  ],

  text: [
    { key: 'fromFile', label: 'Read from a file', type: 'toggle' },
    { key: 'text', label: 'Text', type: 'textarea', showIf: (s) => !s.fromFile },
    {
      key: 'path',
      label: 'Text file',
      type: 'file',
      of: 'text',
      showIf: (s) => !!s.fromFile,
      hint: 'Re-read every second, so another program can update what is on stream.'
    },
    {
      key: 'chatLines',
      label: 'Show only the last lines',
      type: 'range',
      min: 0,
      max: 30,
      step: 1,
      showIf: (s) => !!s.fromFile,
      hint: '0 shows the whole file. Set it for a log that another program keeps adding to.'
    },
    ...textStyle
  ],

  color: [{ key: 'color', label: 'Colour', type: 'color' }],

  browser: [
    { key: 'url', label: 'URL', type: 'url' },
    { key: 'pageWidth', label: 'Width', type: 'number', min: 64, max: 3840, step: 1, half: true },
    { key: 'pageHeight', label: 'Height', type: 'number', min: 64, max: 2160, step: 1, half: true },
    { key: 'pageFps', label: 'Frame rate', type: 'range', min: 1, max: 60, step: 1, unit: 'fps' },
    { key: 'css', label: 'Custom CSS', type: 'textarea' },
    { key: 'refreshOnActivate', label: 'Reload the page when its scene goes on air', type: 'toggle' },
    {
      key: 'muted',
      label: 'Mute the page',
      type: 'toggle',
      hint: 'A page that plays sound is heard through Desktop audio. Mute it here to keep it off stream.'
    }
  ],

  scene: [{ key: 'sceneId', label: 'Scene', type: 'scene' }],

  folder: [],

  chat: feed,

  events: feed,

  alert: [
    {
      key: 'alertKinds',
      label: 'Announce',
      type: 'multi',
      options: [
        { value: 'follow', label: 'Follows' },
        { value: 'subscription', label: 'Subs' },
        { value: 'gift', label: 'Gifts' },
        { value: 'cheer', label: 'Cheers' },
        { value: 'raid', label: 'Raids' },
        { value: 'donation', label: 'Tips' }
      ]
    }
  ],

  viewers: [{ key: 'prefix', label: 'Text before the number', type: 'text' }, ...textStyle],

  label: [
    {
      key: 'labelKind',
      label: 'Shows',
      type: 'select',
      options: [
        { value: 'uptime', label: 'Stream uptime' },
        { value: 'clock', label: 'Clock' },
        { value: 'follow', label: 'Latest follower' },
        { value: 'subscription', label: 'Latest subscriber' },
        { value: 'gift', label: 'Latest gifter' },
        { value: 'cheer', label: 'Latest cheer' },
        { value: 'donation', label: 'Latest tip' },
        { value: 'raid', label: 'Latest raid' }
      ]
    },
    { key: 'prefix', label: 'Text before it', type: 'text' },
    ...textStyle
  ]
}

const ms = (key: keyof SceneSource, label: string, max: number, hint?: string): SourceField => ({
  key,
  label,
  type: 'range',
  min: 0,
  max,
  step: 50,
  scale: 0.001,
  unit: 's',
  half: true,
  hint
})

/**
 * An alert box's settings, as the alert studio lays them out. Every one of
 * them can be set for the box, and again for any event that should differ.
 */
export const ALERT_SECTIONS: { id: string; label: string; fields: SourceField[] }[] = [
  {
    id: 'message',
    label: 'Message',
    fields: [
      { key: 'template', label: 'What it says', type: 'textarea' },
      { key: 'color', label: 'Text', type: 'color', half: true },
      { key: 'accentColor', label: '{name} and {destination}', type: 'color', half: true },
      { key: 'amountColor', label: '{amount}', type: 'color', half: true },
      { key: 'messageColor', label: '{message}', type: 'color', half: true },
      { key: 'textEffect', label: 'Filled-in words', type: 'select', options: TEXT_EFFECTS, half: true },
      { key: 'fontFamily', label: 'Font', type: 'font', half: true },
      { key: 'bold', label: 'Bold', type: 'toggle', half: true },
      { key: 'italic', label: 'Italic', type: 'toggle', half: true },
      { key: 'uppercase', label: 'Uppercase', type: 'toggle', half: true },
      { key: 'background', label: 'Background', type: 'toggle', half: true },
      { key: 'outline', label: 'Outline', type: 'range', min: 0, max: 20, step: 1, unit: '%', half: true },
      { key: 'outlineColor', label: 'Outline colour', type: 'color', half: true, showIf: (s) => (s.outline ?? 0) > 0 },
      {
        key: 'backgroundColor',
        label: 'Background colour',
        type: 'color',
        half: true,
        showIf: (s) => !!s.background
      },
      {
        key: 'backgroundOpacity',
        label: 'Background opacity',
        type: 'range',
        min: 0,
        max: 1,
        step: 0.01,
        scale: 100,
        unit: '%',
        half: true,
        showIf: (s) => !!s.background
      }
    ]
  },
  {
    id: 'timing',
    label: 'Timing and motion',
    fields: [
      ms('waitMs', 'Wait before showing', 10000),
      { key: 'duration', label: 'Time on screen', type: 'range', min: 1, max: 30, step: 0.5, unit: 's', half: true },
      { key: 'enter', label: 'Arrives with', type: 'select', options: ANIMATIONS, half: true },
      { ...ms('animMs', 'Arriving takes', 3000), showIf: (s) => (s.enter ?? 'none') !== 'none' },
      { key: 'exit', label: 'Leaves with', type: 'select', options: ANIMATIONS, half: true },
      { ...ms('exitMs', 'Leaving takes', 3000), showIf: (s) => (s.exit ?? 'none') !== 'none' },
      ms('textDelayMs', 'Words arrive after', 10000),
      { key: 'textEnter', label: 'Words arrive with', type: 'select', options: ANIMATIONS, half: true }
    ]
  },
  {
    id: 'media',
    label: 'Picture and sound',
    fields: [
      {
        key: 'path',
        label: 'Image or video',
        type: 'file',
        of: 'visual',
        hint: 'A video plays from its start each time; one with transparency (WebM) keeps it.'
      },
      {
        key: 'imagePlace',
        label: 'Place it',
        type: 'select',
        options: [
          { value: 'above', label: 'Above the text' },
          { value: 'behind', label: 'Behind the text' }
        ],
        showIf: (s) => !!s.path
      },
      { key: 'soundPath', label: 'Sound', type: 'file', of: 'sound' },
      {
        key: 'volume',
        label: 'Sound volume',
        type: 'range',
        min: 0,
        max: 1,
        step: 0.01,
        scale: 100,
        unit: '%',
        half: true,
        showIf: (s) => !!s.soundPath || !!s.path
      },
      {
        key: 'monitor',
        label: 'Heard by',
        type: 'select',
        half: true,
        options: [
          { value: 'off', label: 'The stream' },
          { value: 'both', label: 'The stream and you' },
          { value: 'monitor', label: 'Only you' }
        ],
        showIf: (s) => !!s.soundPath || !!s.path
      }
    ]
  }
]

/** What the dialog says under a kind's settings, where it needs saying. */
export const SOURCE_NOTES: Partial<Record<SourceKind, string>> = {
  game: 'Hydracast captures the game window rather than hooking into the game, so there is nothing for anti-cheat to object to. A game in exclusive fullscreen may capture black - run it borderless, or use Display capture.',
  window:
    'A minimised window cannot be captured. Games in exclusive fullscreen need Game capture or Display capture.',
  media:
    'Its sound has a strip of its own on the mixer while the scene is live. You will not hear it yourself unless monitoring is switched on there.',
  folder:
    'Drag sources onto a folder in the list to put them in it. Hiding or locking the folder does the same to everything inside, and removing it leaves its sources in the scene.',
  browser:
    'Paste a widget URL from Streamlabs, StreamElements or any overlay service here to use their alerts and overlays.',
  alert:
    'Announces events Hydracast reads from Twitch, YouTube and Kick itself - no Streamlabs account needed. Once it is added, the alert studio opens: what each alert says, its colours, picture, sound and timing, for all events or one at a time.',
  scene: 'Shows another scene inside this one, such as a camera layout reused across scenes.'
}

/** True when a source has what it needs to show or play something. */
export function isSourceComplete(source: SceneSource): boolean {
  switch (source.kind) {
    case 'display':
    case 'window':
      return !!source.captureId
    case 'game':
      return source.gameMode !== 'window' || !!source.captureId
    case 'image':
    case 'media':
      return !!source.path
    case 'slideshow':
      return !!source.paths?.length
    case 'text':
      return source.fromFile ? !!source.path : !!source.text?.trim()
    case 'browser':
      return /^(https?|file):\/\//i.test(source.url?.trim() ?? '')
    case 'scene':
      return !!source.sceneId
    default:
      return true
  }
}
