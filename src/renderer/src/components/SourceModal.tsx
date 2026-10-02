import { useEffect, useMemo, useState } from 'react'
import { motion } from 'framer-motion'
import type { CaptureSource, SceneSource, SourceKind, StudioConfig } from '@shared/studio'
import {
  COMMON_DEFAULTS,
  fitToCanvas,
  isVisual,
  SOURCE_DEFAULTS,
  SOURCE_GROUPS,
  SOURCE_KINDS,
  sourceKindLabel
} from '@shared/studio'
import type { SourceField } from '@shared/sources'
import { ANIMATION_FIELDS, isSourceComplete, SOURCE_FIELDS, SOURCE_NOTES } from '@shared/sources'
import { compositor } from '../studio/compositor'
import { CheckIcon, CloseIcon, PlusIcon, RefreshIcon, TrashIcon } from '../icons'
import { SourceKindIcon } from './StudioPanel'

interface Props {
  studio: StudioConfig
  /** The source being edited, or null to add a new one. */
  source: SceneSource | null
  onClose: () => void
  onSubmit: (source: SceneSource) => void
  /** Saves the source being edited without closing the dialog. */
  onApply: (source: SceneSource) => void
}

/** Offered when the system's own font list cannot be read. */
const FALLBACK_FONTS = [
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

type BoxOf = Pick<SceneSource, 'x' | 'y' | 'width' | 'height'>

/** Where a new source of each kind starts out on the canvas. */
function initialBox(kind: SourceKind, studio: StudioConfig, aspect = 16 / 9): BoxOf {
  const { width: w, height: h } = studio
  const part = (x: number, y: number, width: number, height: number): BoxOf => ({
    x: Math.round(w * x),
    y: Math.round(h * y),
    width: Math.round(w * width),
    height: Math.round(h * height)
  })
  switch (kind) {
    case 'display':
    case 'window':
    case 'game':
    case 'browser':
      return fitToCanvas(aspect, w, h)
    case 'camera': {
      // Bottom-right corner, the conventional home of a facecam.
      const width = Math.round(w * 0.25)
      const height = Math.round(width / (16 / 9))
      const margin = Math.round(w * 0.02)
      return { x: w - width - margin, y: h - height - margin, width, height }
    }
    case 'color':
      return { x: 0, y: 0, width: w, height: h }
    case 'text':
      return part(0.1, 0.4, 0.8, 0.2)
    case 'chat':
      return part(0.7, 0.3, 0.28, 0.62)
    case 'events':
      return part(0.02, 0.3, 0.28, 0.4)
    case 'alert':
      return part(0.2, 0.06, 0.6, 0.24)
    case 'viewers':
      return part(0.02, 0.03, 0.22, 0.06)
    case 'label':
      return part(0.76, 0.03, 0.22, 0.06)
    case 'folder':
      return { x: 0, y: 0, width: 16, height: 16 }
    default:
      return part(0.25, 0.25, 0.5, 0.5)
  }
}

function blankSource(kind: SourceKind, studio: StudioConfig): SceneSource {
  return {
    ...COMMON_DEFAULTS,
    ...structuredClone(SOURCE_DEFAULTS[kind]),
    id: crypto.randomUUID(),
    kind,
    name: sourceKindLabel(kind),
    visible: true,
    locked: false,
    opacity: 1,
    ...initialBox(kind, studio)
  }
}

const fileName = (file: string): string => file.split(/[\\/]/).pop() ?? file

/**
 * Adds a source or edits one. Adding starts with a choice of kind; after that
 * both paths share one form, drawn from the kind's list of settings, so a
 * source can always be re-pointed at a different window or file without
 * deleting and re-placing it.
 */
export default function SourceModal({ studio, source, onClose, onSubmit, onApply }: Props) {
  const editing = source !== null
  const [draft, setDraft] = useState<SceneSource | null>(source ? structuredClone(source) : null)
  const [captures, setCaptures] = useState<CaptureSource[] | null>(null)
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([])
  const [fonts, setFonts] = useState<string[]>(FALLBACK_FONTS)
  /** Keeps the name tracking the picked window or file until the user types their own. */
  const [nameTouched, setNameTouched] = useState(editing)

  const kind = draft?.kind
  const fields = kind ? SOURCE_FIELDS[kind] : []
  // An alert box animates each alert and lists that among its own settings.
  const animated = !!kind && isVisual(kind) && kind !== 'alert'
  const needs = useMemo(() => new Set(fields.map((f) => f.type)), [fields])

  const loadCaptures = (): void => {
    setCaptures(null)
    void window.hydracast
      .listCaptureSources(true)
      .then(setCaptures)
      .catch(() => setCaptures([]))
  }

  useEffect(() => {
    if (needs.has('capture')) loadCaptures()
    if (needs.has('device')) {
      void navigator.mediaDevices
        .enumerateDevices()
        .then(setDevices)
        .catch(() => setDevices([]))
    }
    if (needs.has('font')) {
      // Chromium can list installed fonts; where it will not, the short list
      // of fonts every Windows install has stands in.
      const query = (window as unknown as { queryLocalFonts?: () => Promise<{ family: string }[]> })
        .queryLocalFonts
      if (query) {
        void query()
          .then((all) => {
            const families = [...new Set(all.map((f) => f.family))].sort()
            if (families.length) setFonts(families)
          })
          .catch(() => undefined)
      }
    }
  }, [needs])

  const patch = (change: Partial<SceneSource>): void =>
    setDraft((d) => (d ? { ...d, ...change } : d))

  /** Sources of this kind in other scenes, offered for reuse. */
  const existing = useMemo(() => {
    if (!kind || editing) return []
    const seen = new Set<string>()
    return studio.scenes
      .filter((scene) => scene.id !== studio.activeSceneId)
      .flatMap((scene) => scene.sources.filter((s) => s.kind === kind))
      .filter((s) => (seen.has(s.name) ? false : (seen.add(s.name), true)))
  }, [kind, editing, studio])

  const renderField = (field: SourceField): JSX.Element | null => {
    if (!draft || (field.showIf && !field.showIf(draft))) return null
    const value = draft[field.key]
    const set = (next: unknown): void => patch({ [field.key]: next } as Partial<SceneSource>)
    const wide = field.half ? '' : 'wide'
    const hint = field.hint && (
      <div className="hint" style={{ marginTop: 6 }}>
        {field.hint}
      </div>
    )

    switch (field.type) {
      case 'toggle':
        return (
          <div key={field.key} className={`field ${wide}`}>
            <div className="check" onClick={() => set(!value)}>
              <div className={`checkbox ${value ? 'on' : ''}`}>{!!value && <CheckIcon size={12} />}</div>
              <div className="check-text">
                <div className="t">{field.label}</div>
              </div>
            </div>
            {hint}
          </div>
        )

      case 'range': {
        const scale = field.scale ?? 1
        const shown = Number(value ?? 0) * scale
        return (
          <div key={field.key} className={`field ${wide}`}>
            <label>
              {field.label} - {Number.isInteger(shown) ? shown : shown.toFixed(1)}
              {field.unit ?? ''}
            </label>
            <div className="slider-row" style={{ height: 38 }}>
              <input
                type="range"
                min={field.min}
                max={field.max}
                step={field.step}
                value={Number(value ?? 0)}
                onChange={(e) => set(Number(e.target.value))}
              />
            </div>
            {hint}
          </div>
        )
      }

      case 'color':
        return (
          <div key={field.key} className={`field ${wide}`}>
            <label>{field.label}</label>
            <div className="color-field">
              <input
                type="color"
                value={String(value ?? '#ffffff')}
                onChange={(e) => set(e.target.value)}
              />
              <span className="mono">{String(value ?? '#ffffff')}</span>
            </div>
          </div>
        )

      case 'select':
        return (
          <div key={field.key} className={`field ${wide}`}>
            <label>{field.label}</label>
            <select
              className="input"
              value={String(value ?? '')}
              onChange={(e) => {
                const option = field.options?.find((o) => String(o.value) === e.target.value)
                set(option ? option.value : e.target.value)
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

      case 'multi': {
        const chosen = Array.isArray(value) ? (value as string[]) : []
        return (
          <div key={field.key} className={`field ${wide}`}>
            <label>{field.label}</label>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {field.options?.map((o) => {
                const on = chosen.includes(String(o.value))
                return (
                  <button
                    key={String(o.value)}
                    className={`chip ${on ? 'on' : ''}`}
                    onClick={() =>
                      set(on ? chosen.filter((c) => c !== o.value) : [...chosen, String(o.value)])
                    }
                  >
                    {o.label}
                  </button>
                )
              })}
            </div>
          </div>
        )
      }

      case 'font':
        return (
          <div key={field.key} className={`field ${wide}`}>
            <label>{field.label}</label>
            <select
              className="input"
              value={String(value ?? 'Segoe UI')}
              onChange={(e) => set(e.target.value)}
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

      case 'device': {
        const offered = devices.filter((d) => d.kind === field.of && d.deviceId && d.deviceId !== 'default')
        const what = 'Camera'
        return (
          <div key={field.key} className={`field ${wide}`}>
            <label>{field.label}</label>
            <select
              className="input"
              value={String(value ?? '')}
              onChange={(e) => set(e.target.value)}
            >
              <option value="">Default {what.toLowerCase()}</option>
              {offered.map((d, i) => (
                <option key={d.deviceId} value={d.deviceId}>
                  {d.label || `${what} ${i + 1}`}
                </option>
              ))}
            </select>
          </div>
        )
      }

      case 'scene': {
        const others = studio.scenes.filter((s) => s.id !== studio.activeSceneId)
        return (
          <div key={field.key} className={`field ${wide}`}>
            <label>{field.label}</label>
            {others.length === 0 ? (
              <div className="hint">There is no other scene to show yet. Add one first.</div>
            ) : (
              <select
                className="input"
                value={String(value ?? '')}
                onChange={(e) => {
                  const picked = others.find((s) => s.id === e.target.value)
                  patch({
                    sceneId: e.target.value,
                    ...(nameTouched || !picked ? {} : { name: picked.name })
                  })
                }}
              >
                <option value="">Choose a scene...</option>
                {others.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            )}
          </div>
        )
      }

      case 'file':
        return (
          <div key={field.key} className={`field ${wide}`}>
            <label>{field.label}</label>
            <div style={{ display: 'flex', gap: 8 }}>
              <input className="input mono" readOnly placeholder="No file chosen" value={String(value ?? '')} />
              <button
                className="btn"
                onClick={async () => {
                  const [picked] = await window.hydracast.pickFiles(
                    (field.of ?? 'image') as 'image' | 'media' | 'text' | 'visual' | 'sound',
                    false
                  )
                  if (!picked) return
                  patch({
                    [field.key]: picked,
                    // An alert box is not named after its picture or its sound.
                    ...(nameTouched || draft.kind === 'alert'
                      ? {}
                      : { name: fileName(picked).slice(0, 48) })
                  } as Partial<SceneSource>)
                }}
              >
                Browse
              </button>
              {!!value && draft.kind === 'alert' && (
                <button className="btn icon ghost" title="Remove" onClick={() => set('')}>
                  <TrashIcon size={14} />
                </button>
              )}
            </div>
            {hint}
          </div>
        )

      case 'files': {
        const list = Array.isArray(value) ? (value as string[]) : []
        return (
          <div key={field.key} className={`field ${wide}`}>
            <label>
              {field.label} - {list.length}
            </label>
            <div className="file-list">
              {list.map((file, i) => (
                <div key={`${file}-${i}`} className="file-row" title={file}>
                  <span className="mono">{fileName(file)}</span>
                  <button
                    className="btn icon sm ghost"
                    onClick={() => set(list.filter((_, at) => at !== i))}
                    title="Remove"
                  >
                    <TrashIcon size={13} />
                  </button>
                </div>
              ))}
              <button
                className="studio-empty"
                style={{ margin: 0 }}
                onClick={async () => {
                  const picked = await window.hydracast.pickFiles('image', true)
                  if (picked.length) set([...list, ...picked])
                }}
              >
                <PlusIcon size={14} />
                Add images
              </button>
            </div>
          </div>
        )
      }

      case 'capture': {
        const offered = (captures ?? []).filter((c) => c.kind === field.of)
        const display = field.of === 'display'
        return (
          <div key={field.key} className={`field ${wide}`}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              {field.label}
              <button
                className="btn icon sm ghost"
                onClick={loadCaptures}
                title="Refresh the list"
                style={{ marginLeft: 'auto' }}
              >
                <RefreshIcon size={13} />
              </button>
            </label>
            {captures === null ? (
              <div className="hint">Looking for {display ? 'displays' : 'windows'}...</div>
            ) : offered.length === 0 ? (
              <div className="hint">
                {display
                  ? 'No display could be captured.'
                  : 'No open windows found. A minimised window cannot be captured - restore it and refresh.'}
              </div>
            ) : (
              <div className="capture-grid">
                {offered.map((c) => (
                  <button
                    key={c.id}
                    className={`capture-tile ${draft.captureId === c.id ? 'on' : ''}`}
                    title={c.name}
                    onClick={() =>
                      patch({
                        captureId: c.id,
                        captureName: c.name,
                        ...(nameTouched ? {} : { name: c.name.slice(0, 48) }),
                        // A source being edited keeps the place its owner gave it.
                        ...(editing ? {} : initialBox(draft.kind, studio, c.aspect))
                      })
                    }
                  >
                    <span className="capture-thumb">
                      {c.thumbnail && <img src={c.thumbnail} alt="" />}
                    </span>
                    <span className="capture-name">{c.name}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )
      }

      case 'textarea':
        return (
          <div key={field.key} className={`field ${wide}`}>
            <label>{field.label}</label>
            <textarea
              className={`input ${field.key === 'css' ? 'mono' : ''}`}
              rows={3}
              value={String(value ?? '')}
              onChange={(e) => set(e.target.value)}
            />
            {hint}
          </div>
        )

      case 'number':
        return (
          <div key={field.key} className={`field ${wide}`}>
            <label>{field.label}</label>
            <input
              className="input mono"
              type="number"
              min={field.min}
              max={field.max}
              step={field.step}
              value={Number(value ?? 0)}
              onChange={(e) => set(Number(e.target.value))}
            />
          </div>
        )

      default:
        return (
          <div key={field.key} className={`field ${wide}`}>
            <label>{field.label}</label>
            <input
              className={`input ${field.type === 'url' ? 'mono' : ''}`}
              placeholder={field.type === 'url' ? 'https://' : undefined}
              value={String(value ?? '')}
              onChange={(e) => set(e.target.value)}
            />
            {hint}
          </div>
        )
    }
  }

  const submit = (): void => {
    if (!draft) return
    const next = { ...draft, name: draft.name.trim() || sourceKindLabel(draft.kind) }
    // A browser source is laid out at its page size, so a new one takes that shape.
    if (!editing && next.kind === 'browser') {
      Object.assign(
        next,
        fitToCanvas((next.pageWidth ?? 16) / (next.pageHeight ?? 9), studio.width, studio.height)
      )
    }
    onSubmit(next)
  }

  const title = editing
    ? `${draft?.name} properties`
    : draft
      ? `Add ${sourceKindLabel(draft.kind).toLowerCase()}`
      : 'Add a source'

  return (
    <motion.div
      className="overlay"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <motion.div
        className="modal source-modal"
        initial={{ opacity: 0, y: 24, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 14, scale: 0.98 }}
        transition={{ type: 'spring', stiffness: 320, damping: 30 }}
      >
        <div className="modal-head">
          <h2>{title}</h2>
          <div className="spacer" />
          <button className="btn icon ghost" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>

        <div className="modal-body">
          {!draft &&
            SOURCE_GROUPS.map((group) => (
              <div key={group.id} className="source-group">
                <div className="section-label">{group.label}</div>
                <div className="source-kinds">
                  {group.kinds.map((k) => {
                    const info = SOURCE_KINDS.find((x) => x.kind === k)!
                    return (
                      <button
                        key={k}
                        className="source-kind"
                        onClick={() => setDraft(blankSource(k, studio))}
                      >
                        <span className="source-kind-icon">
                          <SourceKindIcon kind={k} size={18} />
                        </span>
                        <span>
                          <span className="source-kind-name">{info.label}</span>
                          <span className="hint">{info.description}</span>
                        </span>
                      </button>
                    )
                  })}
                </div>
              </div>
            ))}

          {draft && (
            <div className="source-form">
              {existing.length > 0 && (
                <div className="field wide">
                  <label>Source</label>
                  <select
                    className="input"
                    value=""
                    onChange={(e) => {
                      const picked = existing.find((s) => s.id === e.target.value)
                      if (!picked) return
                      // A copy with its own id: it shares the capture behind it
                      // but can be placed differently in this scene.
                      setDraft({ ...structuredClone(picked), id: draft.id })
                      setNameTouched(true)
                    }}
                  >
                    <option value="">New {sourceKindLabel(draft.kind).toLowerCase()}</option>
                    {existing.map((s) => (
                      <option key={s.id} value={s.id}>
                        Use saved: {s.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="field wide">
                <label>Name</label>
                <input
                  className="input"
                  value={draft.name}
                  onChange={(e) => {
                    setNameTouched(true)
                    patch({ name: e.target.value })
                  }}
                />
              </div>

              {fields.map(renderField)}

              {isVisual(draft.kind) && (
                <div className="field wide">
                  <label>Opacity - {Math.round(draft.opacity * 100)}%</label>
                  <div className="slider-row" style={{ height: 38 }}>
                    <input
                      type="range"
                      min={0}
                      max={1}
                      step={0.01}
                      value={draft.opacity}
                      onChange={(e) => patch({ opacity: Number(e.target.value) })}
                    />
                  </div>
                </div>
              )}

              {animated && (
                <>
                  <div className="section-label wide" style={{ gridColumn: '1 / -1' }}>
                    Animation
                  </div>
                  {ANIMATION_FIELDS.map(renderField)}
                </>
              )}

              {SOURCE_NOTES[draft.kind] && (
                <div className="hint wide" style={{ gridColumn: '1 / -1' }}>
                  {SOURCE_NOTES[draft.kind]}
                </div>
              )}
            </div>
          )}
        </div>

        <div className="modal-foot">
          {draft && !editing && (
            <button className="btn ghost" onClick={() => setDraft(null)}>
              Back
            </button>
          )}
          {editing && draft?.kind === 'alert' && (
            <button
              className="btn ghost"
              title="Saves these settings and plays one alert - on stream too, if this scene is live"
              onClick={() => {
                onApply(draft)
                compositor.testAlert(draft)
              }}
            >
              Test alert
            </button>
          )}
          {editing && source?.kind === 'browser' && (
            <button className="btn ghost" onClick={() => compositor.refresh(source)}>
              <RefreshIcon size={13} />
              Refresh page
            </button>
          )}
          <div className="spacer" />
          <button className="btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button
            className="btn primary"
            disabled={!draft || !isSourceComplete(draft)}
            onClick={submit}
          >
            <CheckIcon />
            {editing ? 'Save' : 'Add source'}
          </button>
        </div>
      </motion.div>
    </motion.div>
  )
}
