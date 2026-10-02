/**
 * Filters: what is done to a source's picture between its content and the
 * canvas. A source carries a list of them, applied in order.
 *
 * Like the source settings, each kind's controls are data, so the filters
 * dialog is drawn from this file and a new setting is one line here.
 */

export type FilterKind = 'color' | 'chroma' | 'blur' | 'mask' | 'shadow' | 'scroll'

export interface SourceFilter {
  id: string
  kind: FilterKind
  name: string
  enabled: boolean

  /** Colour correction. Each is -1 to 1 around "unchanged", hue in degrees. */
  brightness?: number
  contrast?: number
  saturation?: number
  hue?: number

  /** Chroma key: the colour removed, and how widely and softly. All 0-1. */
  keyColor?: string
  similarity?: number
  smoothness?: number
  /** How much of the key colour's cast is taken off what is left. */
  spill?: number

  /** Blur radius, canvas px. */
  radius?: number

  /** Mask: the shape the source is cut to. */
  shape?: 'rounded' | 'ellipse'
  /** Corner rounding as a percentage of the shorter side; 50 is a pill. */
  corner?: number

  shadowColor?: string
  /** Canvas px. */
  shadowBlur?: number
  shadowX?: number
  shadowY?: number

  /** Scroll: canvas px a second, wrapping at the source's own edges. */
  speedX?: number
  speedY?: number
}

export const FILTER_KINDS: { kind: FilterKind; label: string; description: string }[] = [
  { kind: 'color', label: 'Colour correction', description: 'Brightness, contrast, saturation and hue' },
  { kind: 'chroma', label: 'Chroma key', description: 'Removes a green or blue screen' },
  { kind: 'mask', label: 'Shape mask', description: 'Rounded corners or a circle - the usual webcam frame' },
  { kind: 'shadow', label: 'Drop shadow', description: 'A soft shadow behind the source' },
  { kind: 'blur', label: 'Blur', description: 'Softens the picture' },
  { kind: 'scroll', label: 'Scroll', description: 'Moves the source across its box, for tickers' }
]

export const FILTER_DEFAULTS: Record<FilterKind, Partial<SourceFilter>> = {
  color: { brightness: 0, contrast: 0, saturation: 0, hue: 0 },
  chroma: { keyColor: '#00ff00', similarity: 0.4, smoothness: 0.08, spill: 0.1 },
  blur: { radius: 8 },
  mask: { shape: 'rounded', corner: 12 },
  shadow: { shadowColor: '#000000', shadowBlur: 24, shadowX: 0, shadowY: 8 },
  scroll: { speedX: 100, speedY: 0 }
}

export interface FilterField {
  key: keyof SourceFilter
  label: string
  type: 'range' | 'color' | 'select'
  min?: number
  max?: number
  step?: number
  /** Multiplies a stored value for display: 100 turns 0-1 into a percentage. */
  scale?: number
  unit?: string
  options?: { value: string; label: string }[]
  showIf?: (filter: SourceFilter) => boolean
}

const around = (key: keyof SourceFilter, label: string): FilterField => ({
  key,
  label,
  type: 'range',
  min: -1,
  max: 1,
  step: 0.01,
  scale: 100,
  unit: '%'
})

const fraction = (key: keyof SourceFilter, label: string): FilterField => ({
  key,
  label,
  type: 'range',
  min: 0,
  max: 1,
  step: 0.01,
  scale: 100,
  unit: '%'
})

export const FILTER_FIELDS: Record<FilterKind, FilterField[]> = {
  color: [
    around('brightness', 'Brightness'),
    around('contrast', 'Contrast'),
    around('saturation', 'Saturation'),
    { key: 'hue', label: 'Hue shift', type: 'range', min: -180, max: 180, step: 1, unit: ' deg' }
  ],
  chroma: [
    { key: 'keyColor', label: 'Key colour', type: 'color' },
    fraction('similarity', 'Similarity'),
    fraction('smoothness', 'Smoothness'),
    fraction('spill', 'Spill reduction')
  ],
  blur: [{ key: 'radius', label: 'Radius', type: 'range', min: 0, max: 60, step: 1, unit: 'px' }],
  mask: [
    {
      key: 'shape',
      label: 'Shape',
      type: 'select',
      options: [
        { value: 'rounded', label: 'Rounded corners' },
        { value: 'ellipse', label: 'Circle / ellipse' }
      ]
    },
    {
      key: 'corner',
      label: 'Rounding',
      type: 'range',
      min: 0,
      max: 50,
      step: 1,
      unit: '%',
      showIf: (f) => f.shape !== 'ellipse'
    }
  ],
  shadow: [
    { key: 'shadowColor', label: 'Colour', type: 'color' },
    { key: 'shadowBlur', label: 'Softness', type: 'range', min: 0, max: 100, step: 1, unit: 'px' },
    { key: 'shadowX', label: 'Offset across', type: 'range', min: -100, max: 100, step: 1, unit: 'px' },
    { key: 'shadowY', label: 'Offset down', type: 'range', min: -100, max: 100, step: 1, unit: 'px' }
  ],
  scroll: [
    { key: 'speedX', label: 'Speed across', type: 'range', min: -500, max: 500, step: 5, unit: 'px/s' },
    { key: 'speedY', label: 'Speed down', type: 'range', min: -500, max: 500, step: 5, unit: 'px/s' }
  ]
}

/** A chroma key works on pixels, so only on sources that are a picture. */
export const KEYABLE_KINDS = ['display', 'window', 'game', 'camera', 'image', 'media', 'browser']

export function filterKindLabel(kind: FilterKind): string {
  return FILTER_KINDS.find((k) => k.kind === kind)?.label ?? kind
}

export function newFilter(id: string, kind: FilterKind): SourceFilter {
  return { ...FILTER_DEFAULTS[kind], id, kind, name: filterKindLabel(kind), enabled: true }
}

const HEX = /^#[0-9a-f]{6}$/i

const num = (value: unknown, fallback: number, min: number, max: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback

/**
 * Brings a saved or imported list of filters into range. Anything that is not
 * a filter this version knows is dropped rather than guessed at.
 */
export function ensureFilters(raw: unknown): SourceFilter[] {
  if (!Array.isArray(raw)) return []
  const out: SourceFilter[] = []
  for (const [index, item] of raw.entries()) {
    if (!item || typeof item !== 'object') continue
    const f = item as Partial<SourceFilter>
    const kind = f.kind
    if (!kind || !FILTER_KINDS.some((k) => k.kind === kind)) continue
    const base = FILTER_DEFAULTS[kind]
    const filter: SourceFilter = {
      id: typeof f.id === 'string' && f.id ? f.id : `filter-${index}`,
      kind,
      name: typeof f.name === 'string' && f.name.trim() ? f.name.slice(0, 60) : filterKindLabel(kind),
      enabled: f.enabled !== false
    }
    for (const field of FILTER_FIELDS[kind]) {
      const value = f[field.key]
      const fallback = base[field.key]
      if (field.type === 'range') {
        Object.assign(filter, {
          [field.key]: num(value, fallback as number, field.min ?? 0, field.max ?? 1)
        })
      } else if (field.type === 'color') {
        Object.assign(filter, {
          [field.key]: typeof value === 'string' && HEX.test(value) ? value : fallback
        })
      } else {
        const known = field.options?.some((o) => o.value === value)
        Object.assign(filter, { [field.key]: known ? value : fallback })
      }
    }
    out.push(filter)
    if (out.length >= 16) break
  }
  return out
}

const active = (filters: SourceFilter[] | undefined, kind: FilterKind): SourceFilter[] =>
  (filters ?? []).filter((f) => f.enabled && f.kind === kind)

/** The first enabled filter of a kind, which is the one that counts. */
export function filterOf(filters: SourceFilter[] | undefined, kind: FilterKind): SourceFilter | null {
  return active(filters, kind)[0] ?? null
}

/**
 * The colour, blur and shadow filters as a canvas `filter` string, in list
 * order. Empty when none of them would change anything. `skipShadow` leaves
 * the shadows out, for a caller that draws them itself.
 */
export function cssFilter(filters: SourceFilter[] | undefined, skipShadow = false): string {
  const parts: string[] = []
  for (const f of filters ?? []) {
    if (!f.enabled) continue
    if (f.kind === 'color') {
      const brightness = 1 + (f.brightness ?? 0)
      // Contrast and saturation climb faster above the middle than they fall
      // below it, so the top half of each slider has somewhere to go.
      const curve = (v: number): number => (v >= 0 ? 1 + v * 2 : 1 + v)
      if (f.brightness) parts.push(`brightness(${brightness.toFixed(3)})`)
      if (f.contrast) parts.push(`contrast(${curve(f.contrast).toFixed(3)})`)
      if (f.saturation) parts.push(`saturate(${curve(f.saturation).toFixed(3)})`)
      if (f.hue) parts.push(`hue-rotate(${Math.round(f.hue)}deg)`)
    } else if (f.kind === 'blur') {
      if ((f.radius ?? 0) > 0) parts.push(`blur(${f.radius}px)`)
    } else if (f.kind === 'shadow' && !skipShadow) {
      parts.push(
        `drop-shadow(${f.shadowX ?? 0}px ${f.shadowY ?? 0}px ${f.shadowBlur ?? 0}px ${f.shadowColor ?? '#000000'})`
      )
    }
  }
  return parts.join(' ')
}

/** The corner radius a mask gives a box, px. */
export function maskRadius(filter: SourceFilter, width: number, height: number): number {
  const shorter = Math.min(width, height)
  return (shorter * Math.min(50, Math.max(0, filter.corner ?? 0))) / 100
}

/** How far a scroll filter has moved a source `seconds` in, wrapped to its box. */
export function scrollOffset(
  filter: SourceFilter,
  seconds: number,
  width: number,
  height: number
): { dx: number; dy: number } {
  const wrap = (speed: number, size: number): number => {
    if (!speed || size <= 0) return 0
    const moved = (speed * seconds) % size
    return moved < 0 ? moved + size : moved
  }
  return { dx: wrap(filter.speedX ?? 0, width), dy: wrap(filter.speedY ?? 0, height) }
}
