import { useEffect, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import type { AlertKind, AlertVariant, SceneSource } from '@shared/studio'
import {
  ALERT_KIND_LABELS,
  ALERT_KINDS,
  ALERT_VARIABLES,
  alertFor,
  alertTiming,
  DEFAULT_ALERT_TEMPLATE
} from '@shared/studio'
import { ALERT_SECTIONS } from '@shared/sources'
import type { SourceField } from '@shared/sources'
import { compositor } from '../studio/compositor'
import { CheckIcon, CloseIcon, PlayIcon } from '../icons'
import { SimpleField, useFonts } from './Fields'

interface Props {
  source: SceneSource
  /** Applies a change at once, so a test shows the alert as it now is. */
  onPatch: (change: Partial<SceneSource>) => void
  onClose: () => void
}

type Scope = 'all' | AlertKind

const seconds = (ms: number): string => `${(ms / 1000).toFixed(ms % 1000 ? 1 : 0)}s`

/**
 * A strip showing how an alert spends its time: the wait, arriving, holding
 * and leaving, with a marker where the words come in.
 */
function Timeline({ source }: { source: SceneSource }) {
  const t = alertTiming(source)
  const part = (ms: number): string => `${(ms / Math.max(1, t.total)) * 100}%`
  return (
    <div className="alert-timeline">
      <div className="alert-timeline-bar">
        {t.delay > 0 && (
          <span className="wait" style={{ width: part(t.delay) }} title={`Waits ${seconds(t.delay)}`}>
            wait
          </span>
        )}
        {t.enter > 0 && (
          <span className="enter" style={{ width: part(t.enter) }} title={`Arrives over ${seconds(t.enter)}`}>
            in
          </span>
        )}
        <span className="hold" style={{ width: part(t.hold) }} title={`Stays up ${seconds(t.hold)}`}>
          on screen
        </span>
        {t.exit > 0 && (
          <span className="exit" style={{ width: part(t.exit) }} title={`Leaves over ${seconds(t.exit)}`}>
            out
          </span>
        )}
        <i
          className="alert-timeline-words"
          style={{ left: part(t.textAt) }}
          title={`The words arrive at ${seconds(t.textAt)}`}
        />
      </div>
      <div className="alert-timeline-scale">
        <span>0s</span>
        <span>words at {seconds(t.textAt)}</span>
        <span>{seconds(t.total)}</span>
      </div>
    </div>
  )
}

/**
 * A live look at the alert box: the part of the stage it occupies, copied
 * frame by frame, so a test plays here with every setting as it will on stream.
 */
function Preview({ source }: { source: SceneSource }) {
  const ref = useRef<HTMLCanvasElement>(null)
  const box = useRef(source)
  box.current = source

  useEffect(() => {
    let frame = 0
    const tick = (): void => {
      const canvas = ref.current
      const stage = compositor.stageCanvas
      const { x, y, width, height } = box.current
      if (canvas && stage.width > 0) {
        // A little of what surrounds the box, for anything that slides in.
        const margin = Math.round(Math.min(width, height) * 0.25)
        const w = width + margin * 2
        const h = height + margin * 2
        const scale = Math.min(1, 720 / w)
        if (canvas.width !== Math.round(w * scale)) canvas.width = Math.round(w * scale)
        if (canvas.height !== Math.round(h * scale)) canvas.height = Math.round(h * scale)
        const ctx = canvas.getContext('2d')!
        ctx.fillStyle = '#000'
        ctx.fillRect(0, 0, canvas.width, canvas.height)
        ctx.drawImage(stage, x - margin, y - margin, w, h, 0, 0, canvas.width, canvas.height)
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [])

  return <canvas ref={ref} className="alert-preview" />
}

/**
 * The alert studio: what an alert says and in which colours, its picture and
 * sound, and how its time on screen is spent - for every event at once, or
 * differently for the ones that should stand out.
 */
export default function AlertModal({ source, onPatch, onClose }: Props) {
  const [scope, setScope] = useState<Scope>('all')
  const fonts = useFonts()
  const template = useRef<HTMLTextAreaElement>(null)
  // What the box was when the studio opened, for Cancel.
  const [original] = useState(() => structuredClone(source))

  const kinds = source.alertKinds ?? []
  const variants = source.variants ?? {}
  const variant: AlertVariant | undefined = scope === 'all' ? undefined : variants[scope]
  // The box as the chosen event has it; for "all events", the box itself.
  const shown = scope === 'all' ? source : alertFor(source, scope)
  const own = variant ? Object.keys(variant).length : 0

  const set = (key: keyof SceneSource, value: unknown): void => {
    if (scope === 'all') {
      onPatch({ [key]: value } as Partial<SceneSource>)
      return
    }
    onPatch({ variants: { ...variants, [scope]: { ...variant, [key]: value } } })
  }

  const dropVariant = (): void => {
    if (scope === 'all') return
    const { [scope]: _gone, ...rest } = variants
    onPatch({ variants: rest })
  }

  const insert = (token: string): void => {
    const el = template.current
    const text = shown.template ?? DEFAULT_ALERT_TEMPLATE
    const at = el ? el.selectionStart : text.length
    const end = el ? el.selectionEnd : text.length
    set('template', `${text.slice(0, at)}{${token}}${text.slice(end)}`)
    // Put the caret after what was inserted, once React has written it.
    requestAnimationFrame(() => {
      if (!el) return
      el.focus()
      el.selectionStart = el.selectionEnd = at + token.length + 2
    })
  }

  const test = (): void =>
    compositor.testAlert(source, scope === 'all' ? (kinds[0] as AlertKind | undefined) : scope)

  const overridden = (key: string): boolean => !!variant && key in variant

  const renderField = (field: SourceField): JSX.Element | null => {
    if (field.showIf && !field.showIf(shown)) return null
    if (field.key === 'template') {
      return (
        <div key={field.key} className={`field wide ${overridden('template') ? 'own' : ''}`}>
          <label>{field.label}</label>
          <textarea
            ref={template}
            className="input"
            rows={3}
            value={shown.template ?? ''}
            placeholder={DEFAULT_ALERT_TEMPLATE}
            onChange={(e) => set('template', e.target.value)}
          />
          <div className="alert-tokens">
            {ALERT_VARIABLES.map((v) => (
              <button key={v.token} className="chip" title={v.label} onClick={() => insert(v.token)}>
                {`{${v.token}}`}
              </button>
            ))}
          </div>
          <div className="hint" style={{ marginTop: 6 }}>
            Each line is a line of the alert, and one with nothing to say is left out. The words in
            braces are filled in from the event and take the colours below.
          </div>
        </div>
      )
    }
    return (
      <div key={field.key} className={`alert-field ${field.half ? '' : 'wide'} ${overridden(field.key) ? 'own' : ''}`}>
        <SimpleField
          field={field}
          value={shown[field.key]}
          fonts={fonts}
          onChange={(value) => set(field.key, value)}
        />
      </div>
    )
  }

  return (
    <motion.div
      className="overlay"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
    >
      <motion.div
        className="modal alert-modal"
        initial={{ opacity: 0, y: 24, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 14, scale: 0.98 }}
        transition={{ type: 'spring', stiffness: 320, damping: 30 }}
      >
        <div className="modal-head">
          <h2>Alert studio</h2>
          <input
            className="input sm alert-name"
            value={source.name}
            onChange={(e) => onPatch({ name: e.target.value })}
            title="The name of this alert box in the sources list"
          />
          <div className="spacer" />
          <button className="btn icon ghost" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>

        <div className="modal-body tool-split">
          <div className="tool-list">
            <div
              className={`tool-row ${scope === 'all' ? 'active' : ''}`}
              onClick={() => setScope('all')}
            >
              <span className="studio-row-name">All events</span>
            </div>
            <div className="section-label">Events</div>
            {ALERT_KINDS.map((kind) => {
              const on = kinds.includes(kind)
              const custom = Object.keys(variants[kind] ?? {}).length > 0
              return (
                <div
                  key={kind}
                  className={`tool-row ${scope === kind ? 'active' : ''} ${on ? '' : 'off'}`}
                  onClick={() => setScope(kind)}
                >
                  <span
                    className={`studio-check ${on ? 'on' : ''}`}
                    title={on ? 'Stop announcing this event' : 'Announce this event'}
                    onClick={(e) => {
                      e.stopPropagation()
                      onPatch({ alertKinds: on ? kinds.filter((k) => k !== kind) : [...kinds, kind] })
                    }}
                  />
                  <span className="studio-row-name">{ALERT_KIND_LABELS[kind]}</span>
                  {custom && (
                    <span className="studio-flag quiet" title="This event has settings of its own">
                      own look
                    </span>
                  )}
                </div>
              )
            })}
            <div className="hint" style={{ marginTop: 10 }}>
              Tick the events this box announces. Choose one to give it a message, picture, sound or
              timing of its own; everything else it takes from All events.
            </div>
          </div>

          <div className="tool-settings">
            <Preview source={source} />
            <div className="alert-bar">
              <button className="btn sm primary" onClick={test} title="Plays one alert - on stream too, if this scene is live">
                <PlayIcon size={12} />
                Test {scope === 'all' ? 'alert' : ALERT_KIND_LABELS[scope].toLowerCase()}
              </button>
              <Timeline source={shown} />
            </div>

            {scope !== 'all' && (
              <div className="alert-scope">
                {own > 0 ? (
                  <>
                    <span>
                      {ALERT_KIND_LABELS[scope]} has {own} setting{own === 1 ? '' : 's'} of its own,
                      marked below.
                    </span>
                    <button className="btn sm ghost" onClick={dropVariant}>
                      Use the shared settings
                    </button>
                  </>
                ) : (
                  <span>
                    {ALERT_KIND_LABELS[scope]} looks like every other event. Change anything below and
                    it applies to this event only.
                  </span>
                )}
              </div>
            )}

            {ALERT_SECTIONS.map((section) => (
              <div key={section.id} className="alert-section">
                <div className="section-label">{section.label}</div>
                <div className="source-form">{section.fields.map(renderField)}</div>
              </div>
            ))}
          </div>
        </div>

        <div className="modal-foot">
          <button
            className="btn ghost"
            title="Put the alert box back as it was when this opened"
            onClick={() => {
              onPatch(original)
              onClose()
            }}
          >
            Cancel
          </button>
          <div className="spacer" />
          <button className="btn primary" onClick={onClose}>
            <CheckIcon />
            Done
          </button>
        </div>
      </motion.div>
    </motion.div>
  )
}
