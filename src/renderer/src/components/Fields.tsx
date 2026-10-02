import { useEffect, useState } from 'react'
import { CheckIcon, TrashIcon } from '../icons'

/** Offered when the system's own font list cannot be read. */
export const FALLBACK_FONTS = [
  'Segoe UI',
  'Arial',
  'Bahnschrift',
  'Calibri',
  'Cascadia Code',
  'Consolas',
  'Comic Sans MS',
  'Georgia',
  'Impact',
  'Tahoma',
  'Times New Roman',
  'Trebuchet MS',
  'Verdana'
]

/**
 * The fonts installed on this PC. Chromium can list them; where it will not,
 * the short list of fonts every Windows install has stands in.
 */
export function useFonts(): string[] {
  const [fonts, setFonts] = useState<string[]>(FALLBACK_FONTS)
  useEffect(() => {
    const query = (window as unknown as { queryLocalFonts?: () => Promise<{ family: string }[]> })
      .queryLocalFonts
    if (!query) return
    void query()
      .then((all) => {
        const families = [...new Set(all.map((f) => f.family))].sort()
        if (families.length) setFonts(families)
      })
      .catch(() => undefined)
  }, [])
  return fonts
}

/** One setting, as the lists in `@shared/sources` and `@shared/filters` describe it. */
export interface FieldSpec {
  key: string
  label: string
  type: string
  options?: { value: string | number; label: string }[]
  min?: number
  max?: number
  step?: number
  scale?: number
  unit?: string
  of?: string
  hint?: string
  half?: boolean
}

/**
 * Draws one setting and reports what it is changed to. It covers the kinds of
 * setting that need nothing but their own value; the source dialog draws the
 * few that need more - a window picker, a device list - itself.
 */
export function SimpleField({
  field,
  value,
  onChange,
  fonts = FALLBACK_FONTS
}: {
  field: FieldSpec
  value: unknown
  onChange: (value: unknown) => void
  fonts?: string[]
}): JSX.Element {
  const wide = field.half ? '' : 'wide'
  const hint = field.hint && (
    <div className="hint" style={{ marginTop: 6 }}>
      {field.hint}
    </div>
  )

  switch (field.type) {
    case 'toggle':
      return (
        <div className={`field ${wide}`}>
          <div className="check" onClick={() => onChange(!value)}>
            <div className={`checkbox ${value ? 'on' : ''}`}>{!!value && <CheckIcon size={12} />}</div>
            <div className="check-text">
              <div className="t">{field.label}</div>
            </div>
          </div>
          {hint}
        </div>
      )

    case 'range': {
      const shown = Number(value ?? 0) * (field.scale ?? 1)
      return (
        <div className={`field ${wide}`}>
          <label>
            {field.label} - {Number.isInteger(shown) ? shown : shown.toFixed(shown < 10 ? 2 : 1)}
            {field.unit ?? ''}
          </label>
          <div className="slider-row" style={{ height: 38 }}>
            <input
              type="range"
              min={field.min}
              max={field.max}
              step={field.step}
              value={Number(value ?? 0)}
              onChange={(e) => onChange(Number(e.target.value))}
            />
          </div>
          {hint}
        </div>
      )
    }

    case 'color':
      return (
        <div className={`field ${wide}`}>
          <label>{field.label}</label>
          <div className="color-field">
            <input
              type="color"
              value={String(value ?? '#ffffff')}
              onChange={(e) => onChange(e.target.value)}
            />
            <span className="mono">{String(value ?? '#ffffff')}</span>
          </div>
        </div>
      )

    case 'select':
      return (
        <div className={`field ${wide}`}>
          <label>{field.label}</label>
          <select
            className="input"
            value={String(value ?? '')}
            onChange={(e) => {
              const option = field.options?.find((o) => String(o.value) === e.target.value)
              onChange(option ? option.value : e.target.value)
            }}
          >
            {field.options?.map((o) => (
              <option key={String(o.value)} value={String(o.value)}>
                {o.label}
              </option>
            ))}
          </select>
          {hint}
        </div>
      )

    case 'font':
      return (
        <div className={`field ${wide}`}>
          <label>{field.label}</label>
          <select
            className="input"
            value={String(value ?? 'Segoe UI')}
            onChange={(e) => onChange(e.target.value)}
          >
            {!fonts.includes(String(value ?? '')) && value ? (
              <option value={String(value)}>{String(value)}</option>
            ) : null}
            {fonts.map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>
        </div>
      )

    case 'file':
      return (
        <div className={`field ${wide}`}>
          <label>{field.label}</label>
          <div style={{ display: 'flex', gap: 8 }}>
            <input
              className="input mono"
              readOnly
              placeholder="No file chosen"
              value={String(value ?? '')}
            />
            <button
              className="btn"
              onClick={async () => {
                const [picked] = await window.hydracast.pickFiles(
                  (field.of ?? 'image') as 'image' | 'media' | 'text' | 'visual' | 'sound',
                  false
                )
                if (picked) onChange(picked)
              }}
            >
              Browse
            </button>
            {!!value && (
              <button className="btn icon ghost" title="Remove" onClick={() => onChange('')}>
                <TrashIcon size={14} />
              </button>
            )}
          </div>
          {hint}
        </div>
      )

    case 'textarea':
      return (
        <div className={`field ${wide}`}>
          <label>{field.label}</label>
          <textarea
            className="input"
            rows={3}
            value={String(value ?? '')}
            onChange={(e) => onChange(e.target.value)}
          />
          {hint}
        </div>
      )

    case 'number':
      return (
        <div className={`field ${wide}`}>
          <label>{field.label}</label>
          <input
            className="input mono"
            type="number"
            min={field.min}
            max={field.max}
            step={field.step}
            value={Number(value ?? 0)}
            onChange={(e) => onChange(Number(e.target.value))}
          />
          {hint}
        </div>
      )

    default:
      return (
        <div className={`field ${wide}`}>
          <label>{field.label}</label>
          <input
            className="input"
            value={String(value ?? '')}
            onChange={(e) => onChange(e.target.value)}
          />
          {hint}
        </div>
      )
  }
}
