import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent
} from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import type { IngestState } from '@shared/types'
import type { Box, ResizeHandle, StudioConfig } from '@shared/studio'
import {
  activeScene,
  commitEdit,
  containRect,
  editedStudio,
  hitTest,
  hugsItsContent,
  isDraftDirty,
  paintedSources,
  patchSource,
  removeSource,
  resizeBox,
  snapMove
} from '@shared/studio'
import { compositor } from '../studio/compositor'
import { PlusIcon, SignalIcon } from '../icons'

interface Props {
  studio: StudioConfig
  selectedId: string | null
  onSelect: (id: string | null) => void
  onChange: (next: StudioConfig) => void
  onAdd: () => void
  onEdit: (id: string) => void
  broadcasting: boolean
  encoding: boolean
  ingest: IngestState
  destinationCount: number
}

const HANDLES: ResizeHandle[] = ['nw', 'ne', 'sw', 'se']
/** How close, in screen pixels, a dragged source snaps to an edge or centre. */
const SNAP_PX = 8

/**
 * The studio's stage: the live canvas, with the selected source's box drawn
 * over it for moving and resizing.
 *
 * The selection is DOM laid over the canvas rather than painted into it. The
 * canvas is the stream, so anything drawn on it would go out to the audience.
 */
export default function StudioPreview({
  studio,
  selectedId,
  onSelect,
  onChange,
  onAdd,
  onEdit,
  broadcasting,
  encoding,
  ingest,
  destinationCount
}: Props) {
  const frameRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const programRef = useRef<HTMLDivElement>(null)
  const [frame, setFrame] = useState({ width: 0, height: 0 })
  // Re-render when a capture opens, closes or changes size.
  useSyncExternalStore(compositor.subscribe, compositor.getVersion)

  // Drags read the config through a ref: their listeners outlive the render
  // that created them, and a stale config would undo every other edit made
  // since the drag began.
  const studioRef = useRef(studio)
  studioRef.current = studio

  useEffect(() => {
    const el = frameRef.current
    if (!el) return
    const observer = new ResizeObserver(() =>
      setFrame({ width: el.clientWidth, height: el.clientHeight })
    )
    observer.observe(el)
    setFrame({ width: el.clientWidth, height: el.clientHeight })
    return () => observer.disconnect()
  }, [])

  // In studio mode the stage shows what is being arranged, and what is on air
  // moves to a small monitor in the corner.
  const studioMode = studio.draft !== null

  // Borrow the compositor's canvases for as long as this panel is on screen.
  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const placed: [HTMLElement, HTMLCanvasElement][] = [
      [stage, studioMode ? compositor.draftCanvas : compositor.canvas]
    ]
    if (studioMode && programRef.current) placed.push([programRef.current, compositor.canvas])
    for (const [parent, canvas] of placed) parent.prepend(canvas)
    return () => {
      for (const [parent, canvas] of placed) {
        if (canvas.parentElement === parent) parent.removeChild(canvas)
      }
    }
  }, [studioMode])

  // The studio as the editor sees it: the draft's scenes in studio mode.
  const view = editedStudio(studio)
  const edit = (next: StudioConfig): void => onChange(commitEdit(studio, next))
  const scene = activeScene(view)
  const sources = paintedSources(scene)
  const fit = containRect(
    { x: 0, y: 0, width: frame.width, height: frame.height },
    studio.width,
    studio.height
  )
  const scale = fit.width / studio.width || 1
  const selected = sources.find((s) => s.id === selectedId && s.visible) ?? null

  const toCanvas = (clientX: number, clientY: number): { x: number; y: number } => {
    const rect = stageRef.current!.getBoundingClientRect()
    const k = studioRef.current.width / rect.width
    return { x: (clientX - rect.left) * k, y: (clientY - rect.top) * k }
  }

  /** Follows the pointer until it is released, applying each new box. */
  const track = (compute: (ev: PointerEvent) => Box, sourceId: string): void => {
    const onMove = (ev: PointerEvent): void => {
      const box = compute(ev)
      const current = editedStudio(studioRef.current)
      onChange(
        commitEdit(
          studioRef.current,
          patchSource(current, current.activeSceneId, sourceId, {
            x: Math.round(box.x),
            y: Math.round(box.y),
            width: Math.round(box.width),
            height: Math.round(box.height)
          })
        )
      )
    }
    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const startMove = (e: ReactPointerEvent): void => {
    if (e.button !== 0) return
    stageRef.current?.focus()
    const point = toCanvas(e.clientX, e.clientY)
    const hit = hitTest(scene, point.x, point.y)
    onSelect(hit?.id ?? null)
    if (!hit) return

    const start: Box = { x: hit.x, y: hit.y, width: hit.width, height: hit.height }
    track((ev) => {
      const now = toCanvas(ev.clientX, ev.clientY)
      const moved = { ...start, x: start.x + now.x - point.x, y: start.y + now.y - point.y }
      const current = editedStudio(studioRef.current)
      // Ctrl is the usual "let me place this freely" modifier.
      return ev.ctrlKey ? moved : snapMove(moved, current.width, current.height, SNAP_PX / scale)
    }, hit.id)
  }

  const startResize = (handle: ResizeHandle) => (e: ReactPointerEvent) => {
    if (e.button !== 0 || !selected) return
    e.stopPropagation()
    e.preventDefault()
    const start: Box = {
      x: selected.x,
      y: selected.y,
      width: selected.width,
      height: selected.height
    }
    // A capture or an image has a shape of its own to keep; a chat box or a
    // colour block is whatever shape it is dragged to. Shift swaps the two.
    const keepAspect = hugsItsContent(selected) !== e.shiftKey
    track((ev) => {
      const now = toCanvas(ev.clientX, ev.clientY)
      return resizeBox(start, handle, now.x, now.y, keepAspect)
    }, selected.id)
  }

  const onKeyDown = (e: ReactKeyboardEvent): void => {
    if (!selected) return
    if (e.key === 'Escape') {
      onSelect(null)
      return
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault()
      edit(removeSource(view, view.activeSceneId, selected.id))
      onSelect(null)
      return
    }
    const step = e.shiftKey ? 10 : 1
    const delta: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step]
    }
    const move = delta[e.key]
    if (!move || selected.locked) return
    e.preventDefault()
    edit(
      patchSource(view, view.activeSceneId, selected.id, {
        x: selected.x + move[0],
        y: selected.y + move[1]
      })
    )
  }

  const place = (box: Box): CSSProperties => ({
    left: box.x * scale,
    top: box.y * scale,
    width: box.width * scale,
    height: box.height * scale
  })

  // Sources that should be on screen but have nothing to show yet.
  const waiting = sources.filter((s) => s.visible && compositor.infoFor(s).status !== 'ok')

  return (
    <div className="preview studio-preview" ref={frameRef}>
      <div
        ref={stageRef}
        className="studio-stage"
        tabIndex={0}
        style={{ left: fit.x, top: fit.y, width: fit.width, height: fit.height }}
        onPointerDown={startMove}
        onDoubleClick={(e) => {
          const point = toCanvas(e.clientX, e.clientY)
          const hit = hitTest(scene, point.x, point.y)
          if (hit) onEdit(hit.id)
        }}
        onKeyDown={onKeyDown}
      >
        {waiting.map((s) => {
          const info = compositor.infoFor(s)
          return (
            <div key={s.id} className={`studio-waiting ${info.status}`} style={place(s)}>
              <span>
                {s.name}
                {info.status === 'loading' ? ' - opening...' : info.detail ? ` - ${info.detail}` : ''}
              </span>
            </div>
          )
        })}

        {selected && (
          <div className={`studio-selection ${selected.locked ? 'locked' : ''}`} style={place(selected)}>
            {!selected.locked &&
              HANDLES.map((h) => (
                <span key={h} className={`studio-handle ${h}`} onPointerDown={startResize(h)} />
              ))}
          </div>
        )}
      </div>

      {sources.length === 0 && (
        <div className="preview-idle studio-idle">
          <h3>{scene.name} is empty</h3>
          <button className="btn primary" onClick={onAdd}>
            <PlusIcon />
            Add a source
          </button>
          <p>
            Add a game, a display, a webcam, an overlay or a chat box. What you arrange here is
            exactly what goes out to every destination.
          </p>
        </div>
      )}

      {studioMode && (
        <div className="studio-program" title="What the audience sees right now">
          <div ref={programRef} className="studio-program-view" />
          <span className="studio-program-tag">
            <span className={`dot ${broadcasting ? 'live' : ''}`} />
            {broadcasting ? 'On air' : 'Live feed'}
          </span>
        </div>
      )}

      <div className="preview-overlay">
        <div className="preview-top">
          <AnimatePresence>
            {broadcasting && (
              <motion.div
                className="live-badge"
                initial={{ opacity: 0, y: -8, scale: 0.9 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -8, scale: 0.9 }}
                transition={{ type: 'spring', stiffness: 420, damping: 26 }}
              >
                <span className="ring" />
                LIVE
              </motion.div>
            )}
          </AnimatePresence>
          {studioMode && (
            <span className="pill studio-mode-pill">
              Studio mode{isDraftDirty(studio) ? ' - changes not on air' : ''}
            </span>
          )}
          <div className="spacer" />
          {broadcasting && (
            <span className="pill" style={{ background: 'rgba(0,0,0,0.45)' }}>
              <SignalIcon />
              {destinationCount} destination{destinationCount === 1 ? '' : 's'}
            </span>
          )}
        </div>

        <div className="preview-bottom">
          <span className="pill mono" style={{ background: 'rgba(0,0,0,0.5)' }}>
            {studio.width}x{studio.height}
          </span>
          <span className="pill mono" style={{ background: 'rgba(0,0,0,0.5)' }}>
            {studio.fps} fps
          </span>
          {encoding && ingest.publishing && (
            <span className="pill mono" style={{ background: 'rgba(0,0,0,0.5)' }}>
              {ingest.bitrateKbps.toLocaleString()} kbps
            </span>
          )}
        </div>
      </div>
    </div>
  )
}
