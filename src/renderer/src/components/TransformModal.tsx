import { motion } from 'framer-motion'
import type { SceneSource, StudioConfig, TransformAction } from '@shared/studio'
import {
  applyCrop,
  BLEND_MODES,
  canCrop,
  cropOf,
  hugsItsContent,
  MAX_CROP,
  MIN_SOURCE_SIZE,
  normalizeAngle,
  transformSource
} from '@shared/studio'
import { compositor } from '../studio/compositor'
import { CheckIcon, CloseIcon } from '../icons'

interface Props {
  /** The studio as the editor sees it. */
  studio: StudioConfig
  source: SceneSource
  /** Applies a change at once: the stage behind the dialog is the preview. */
  onPatch: (change: Partial<SceneSource>) => void
  onClose: () => void
}

function NumberField({
  label,
  value,
  onChange,
  min,
  max,
  step = 1,
  unit
}: {
  label: string
  value: number
  onChange: (value: number) => void
  min?: number
  max?: number
  step?: number
  unit?: string
}) {
  return (
    <div className="field">
      <label>
        {label}
        {unit ? `, ${unit}` : ''}
      </label>
      <input
        className="input mono"
        type="number"
        min={min}
        max={max}
        step={step}
        value={Number.isFinite(value) ? value : 0}
        onChange={(e) => {
          const next = Number(e.target.value)
          if (!Number.isFinite(next)) return
          onChange(Math.min(max ?? Infinity, Math.max(min ?? -Infinity, next)))
        }}
      />
    </div>
  )
}

function Toggle({ label, on, onClick }: { label: string; on: boolean; onClick: () => void }) {
  return (
    <div className="field">
      <div className="check" onClick={onClick}>
        <div className={`checkbox ${on ? 'on' : ''}`}>{on && <CheckIcon size={12} />}</div>
        <div className="check-text">
          <div className="t">{label}</div>
        </div>
      </div>
    </div>
  )
}

/**
 * A source's place on the canvas, by number: position, size, rotation, crop,
 * flip and blending. Everything is applied as it is typed.
 */
export default function TransformModal({ studio, source, onPatch, onClose }: Props) {
  const crop = cropOf(source)
  const percent = (fraction: number): number => Math.round(fraction * 1000) / 10
  const run = (action: TransformAction): void =>
    onPatch(transformSource(source, action, studio.width, studio.height, compositor.fullSize(source)))

  // A source that keeps its content's shape changes both sides together.
  const shaped = hugsItsContent(source)
  const aspect = source.width / Math.max(1, source.height)
  const setWidth = (width: number): void =>
    onPatch(shaped ? { width, height: Math.max(MIN_SOURCE_SIZE, Math.round(width / aspect)) } : { width })
  const setHeight = (height: number): void =>
    onPatch(shaped ? { height, width: Math.max(MIN_SOURCE_SIZE, Math.round(height * aspect)) } : { height })

  const setCrop = (side: keyof typeof crop, value: number): void => {
    const next = applyCrop(source, { [side]: value / 100 })
    onPatch({
      ...next,
      x: Math.round(next.x),
      y: Math.round(next.y),
      width: Math.round(next.width),
      height: Math.round(next.height)
    })
  }

  return (
    <motion.div
      className="overlay light"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <motion.div
        className="modal tool-modal"
        initial={{ opacity: 0, y: 24, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 14, scale: 0.98 }}
        transition={{ type: 'spring', stiffness: 320, damping: 30 }}
      >
        <div className="modal-head">
          <h2>Transform - {source.name}</h2>
          <div className="spacer" />
          <button className="btn icon ghost" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>

        <div className="modal-body">
          <div className="tool-actions">
            <button className="btn sm" onClick={() => run('fit')}>
              Fit to screen
            </button>
            <button className="btn sm" onClick={() => run('stretch')}>
              Stretch to screen
            </button>
            <button className="btn sm" onClick={() => run('center')}>
              Centre
            </button>
            <button className="btn sm" onClick={() => run('rotateCCW')} title="Rotate 90 degrees anticlockwise">
              -90&deg;
            </button>
            <button className="btn sm" onClick={() => run('rotateCW')} title="Rotate 90 degrees clockwise">
              +90&deg;
            </button>
            <div className="spacer" />
            <button className="btn sm ghost" onClick={() => run('reset')}>
              Reset
            </button>
          </div>

          <div className="tool-grid">
            <div className="section-label">Position and size</div>
            <NumberField label="Left" unit="px" value={Math.round(source.x)} onChange={(x) => onPatch({ x })} />
            <NumberField label="Top" unit="px" value={Math.round(source.y)} onChange={(y) => onPatch({ y })} />
            <NumberField
              label="Width"
              unit="px"
              min={MIN_SOURCE_SIZE}
              value={Math.round(source.width)}
              onChange={setWidth}
            />
            <NumberField
              label="Height"
              unit="px"
              min={MIN_SOURCE_SIZE}
              value={Math.round(source.height)}
              onChange={setHeight}
            />

            <div className="field wide">
              <label>Rotation - {source.rotation ?? 0}&deg;</label>
              <div className="slider-row" style={{ height: 38 }}>
                <input
                  type="range"
                  min={-180}
                  max={180}
                  step={1}
                  value={source.rotation ?? 0}
                  onChange={(e) => onPatch({ rotation: normalizeAngle(Number(e.target.value)) })}
                  onDoubleClick={() => onPatch({ rotation: 0 })}
                />
              </div>
            </div>

            <Toggle label="Flip horizontal" on={!!source.flipH} onClick={() => run('flipH')} />
            <Toggle label="Flip vertical" on={!!source.flipV} onClick={() => run('flipV')} />
            {source.kind !== 'text' && (
              <div className="field wide">
                <div className="check" onClick={() => onPatch({ stretch: !source.stretch })}>
                  <div className={`checkbox ${source.stretch ? 'on' : ''}`}>
                    {source.stretch && <CheckIcon size={12} />}
                  </div>
                  <div className="check-text">
                    <div className="t">Stretch to fill the box</div>
                    <div className="d">Off, the picture keeps its own shape inside the box.</div>
                  </div>
                </div>
              </div>
            )}

            {canCrop(source.kind) && (
              <>
                <div className="section-label">Crop</div>
                {(
                  [
                    ['cropLeft', 'Left'],
                    ['cropRight', 'Right'],
                    ['cropTop', 'Top'],
                    ['cropBottom', 'Bottom']
                  ] as const
                ).map(([side, label]) => (
                  <NumberField
                    key={side}
                    label={label}
                    unit="%"
                    min={0}
                    max={MAX_CROP * 100}
                    step={0.5}
                    value={percent(crop[side])}
                    onChange={(value) => setCrop(side, value)}
                  />
                ))}
                <div className="hint wide">
                  On the preview, hold Alt or Ctrl and drag a handle to crop by eye.
                </div>
              </>
            )}

            <div className="section-label">Blending</div>
            <div className="field">
              <label>Blending mode</label>
              <select
                className="input"
                value={source.blend ?? 'normal'}
                onChange={(e) => onPatch({ blend: e.target.value as SceneSource['blend'] })}
              >
                {BLEND_MODES.map((mode) => (
                  <option key={mode.value} value={mode.value}>
                    {mode.label}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Opacity - {Math.round(source.opacity * 100)}%</label>
              <div className="slider-row" style={{ height: 38 }}>
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={source.opacity}
                  onChange={(e) => onPatch({ opacity: Number(e.target.value) })}
                />
              </div>
            </div>
          </div>
        </div>

        <div className="modal-foot">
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
