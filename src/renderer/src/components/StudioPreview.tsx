import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent
} from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import type { IngestState, PreviewQuality } from '@shared/types'
import type { Box, ResizeHandle, SceneSource, StudioConfig } from '@shared/studio'
import {
  activeScene,
  canCrop,
  commitEdit,
  containRect,
  cropBox,
  editedStudio,
  hitTest,
  hugsItsContent,
  isDraftDirty,
  paintedSources,
  patchSources,
  RESIZE_HANDLES,
  resizeBox,
  rotationTo,
  snapMove
} from '@shared/studio'
import { compositor, PREVIEW_LOW_FPS } from '../studio/compositor'
import type { EditHistory, SourceActions, SourceTool } from '../studio/sourceMenu'
import { copySource, pasteSource, remove, sourceMenu, transform } from '../studio/sourceMenu'
import { PlusIcon, SignalIcon } from '../icons'
import ContextMenu from './ContextMenu'
import type { MenuState } from './ContextMenu'

interface Props {
  studio: StudioConfig
  /** How much work goes into what is shown here. What is streamed is not affected. */
  quality: PreviewQuality
  /** The source selected last, which is the one the handles belong to. */
  selectedId: string | null
  /** Every selected source. */
  selectedIds: string[]
  onSelect: (id: string | null, add?: boolean) => void
  onSelectAll: (ids: string[]) => void
  onChange: (next: StudioConfig) => void
  onAdd: () => void
  /** Opens the dialog that brings scenes over from Streamlabs. */
  onImport: () => void
  onEdit: (id: string) => void
  /** Opens a source in its properties, transform or filters dialog. */
  onTool: (tool: SourceTool, id: string) => void
  onRename: (id: string) => void
  history: EditHistory
  broadcasting: boolean
  encoding: boolean
  ingest: IngestState
  destinationCount: number
}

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
  quality,
  selectedId,
  selectedIds,
  onSelect,
  onSelectAll,
  onChange,
  onAdd,
  onImport,
  onEdit,
  onTool,
  onRename,
  history,
  broadcasting,
  encoding,
  ingest,
  destinationCount
}: Props) {
  const frameRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const programRef = useRef<HTMLDivElement>(null)
  const [frame, setFrame] = useState({ width: 0, height: 0 })
  const [menu, setMenu] = useState<MenuState | null>(null)
  /** True while a handle is being dragged to crop rather than to resize. */
  const [cropping, setCropping] = useState(false)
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
  // At low quality the full-size canvases stay off screen, where Chromium does
  // not have to present them, and a small copy refreshed a few times a second
  // stands in; with the preview off, nothing is shown at all.
  useEffect(() => {
    compositor.previewQuality = quality
    const stage = stageRef.current
    if (!stage || quality === 'off') return
    const sources: [HTMLElement, HTMLCanvasElement][] = [[stage, studioMode ? compositor.draftCanvas : compositor.canvas]]
    if (studioMode && programRef.current) sources.push([programRef.current, compositor.canvas])
    const refresh: (() => void)[] = []
    const placed: [HTMLElement, HTMLCanvasElement][] =
      quality === 'full'
        ? sources
        : sources.map(([parent, source]) => {
            const copy = document.createElement('canvas')
            copy.width = Math.max(160, Math.round(studio.width / 3))
            copy.height = Math.max(90, Math.round(studio.height / 3))
            const ctx = copy.getContext('2d', { alpha: false })
            refresh.push(() => ctx?.drawImage(source, 0, 0, copy.width, copy.height))
            return [parent, copy] as [HTMLElement, HTMLCanvasElement]
          })
    for (const draw of refresh) draw()
    const timer = refresh.length ? setInterval(() => refresh.forEach((draw) => draw()), 1000 / PREVIEW_LOW_FPS) : null
    for (const [parent, canvas] of placed) parent.prepend(canvas)
    return () => {
      if (timer) clearInterval(timer)
      for (const [parent, canvas] of placed) {
        if (canvas.parentElement === parent) parent.removeChild(canvas)
      }
    }
  }, [studioMode, quality, studio.width, studio.height])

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
  const chosen = sources.filter((s) => selectedIds.includes(s.id) && s.visible)
  const several = chosen.length > 1

  const toCanvas = (clientX: number, clientY: number): { x: number; y: number } => {
    const rect = stageRef.current!.getBoundingClientRect()
    const k = studioRef.current.width / rect.width
    return { x: (clientX - rect.left) * k, y: (clientY - rect.top) * k }
  }

  const actions: SourceActions = {
    view,
    edit,
    selection: selectedIds,
    select: onSelect,
    selectAll: onSelectAll,
    drafting: studioMode,
    open: onTool,
    rename: onRename,
    add: onAdd,
    history
  }

  const whole = (box: Box): Box => ({
    x: Math.round(box.x),
    y: Math.round(box.y),
    width: Math.round(box.width),
    height: Math.round(box.height)
  })

  /** Follows the pointer until it is released, applying each change it makes. */
  const track = (
    compute: (ev: PointerEvent) => Record<string, Partial<SceneSource>>,
    done?: () => void
  ): void => {
    const onMove = (ev: PointerEvent): void => {
      const current = editedStudio(studioRef.current)
      onChange(commitEdit(studioRef.current, patchSources(current, current.activeSceneId, compute(ev))))
    }
    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      done?.()
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const startMove = (e: ReactPointerEvent): void => {
    if (e.button !== 0) return
    stageRef.current?.focus()
    const point = toCanvas(e.clientX, e.clientY)
    const hit = hitTest(scene, point.x, point.y)
    // Shift or Ctrl adds to the selection, or takes away from it, without moving anything.
    if (e.shiftKey || e.ctrlKey) {
      if (hit) onSelect(hit.id, true)
      return
    }
    if (!hit) {
      onSelect(null)
      return
    }
    // Dragging one of several selected sources moves them all; dragging
    // anything else selects it alone.
    const together = several && chosen.some((s) => s.id === hit.id) ? chosen.filter((s) => !s.locked) : [hit]
    if (together.length === 1) onSelect(hit.id)

    const start: Box = { x: hit.x, y: hit.y, width: hit.width, height: hit.height }
    const starts = together.map((s) => ({ id: s.id, x: s.x, y: s.y }))
    track((ev) => {
      const now = toCanvas(ev.clientX, ev.clientY)
      const moved = { ...start, x: start.x + now.x - point.x, y: start.y + now.y - point.y }
      const current = editedStudio(studioRef.current)
      // Ctrl is the usual "let me place this freely" modifier. The source under
      // the pointer is the one that snaps; the rest keep their place beside it.
      const placed = whole(
        ev.ctrlKey ? moved : snapMove(moved, current.width, current.height, SNAP_PX / scale)
      )
      const dx = placed.x - start.x
      const dy = placed.y - start.y
      return Object.fromEntries(starts.map((s) => [s.id, { x: Math.round(s.x + dx), y: Math.round(s.y + dy) }]))
    })
  }

  const startResize = (handle: ResizeHandle) => (e: ReactPointerEvent) => {
    if (e.button !== 0 || !selected || several) return
    e.stopPropagation()
    e.preventDefault()
    stageRef.current?.focus()
    const start = selected
    const rotation = start.rotation ?? 0

    // Alt - or Ctrl - turns the drag into a crop: the picture stays where it
    // is and the edge closes in over it.
    if ((e.altKey || e.ctrlKey) && canCrop(start.kind)) {
      setCropping(true)
      track(
        (ev) => {
          const now = toCanvas(ev.clientX, ev.clientY)
          const next = cropBox(start, handle, now.x, now.y)
          return { [start.id]: { ...next, ...whole(next) } }
        },
        () => setCropping(false)
      )
      return
    }

    const shaped = hugsItsContent(start)
    const corner = handle.length === 2
    // A capture or an image has a shape of its own to keep; a chat box or a
    // colour block is whatever shape it is dragged to. Shift swaps the two.
    const keepAspect = shaped !== e.shiftKey
    track((ev) => {
      const now = toCanvas(ev.clientX, ev.clientY)
      const box = whole(resizeBox(start, handle, now.x, now.y, keepAspect, rotation))
      // Pulling one edge of a picture, or a corner with Shift, changes its
      // shape, which only a stretched source can take.
      return { [start.id]: shaped && (!corner || !keepAspect) ? { ...box, stretch: true } : box }
    })
  }

  const startRotate = (e: ReactPointerEvent): void => {
    if (e.button !== 0 || !selected) return
    e.stopPropagation()
    e.preventDefault()
    stageRef.current?.focus()
    const start = selected
    track((ev) => {
      const now = toCanvas(ev.clientX, ev.clientY)
      return { [start.id]: { rotation: rotationTo(start, now.x, now.y, ev.shiftKey) } }
    })
  }

  const onKeyDown = (e: ReactKeyboardEvent): void => {
    const key = e.key.toLowerCase()
    if (e.ctrlKey && !e.shiftKey && !e.altKey && key === 'v') {
      e.preventDefault()
      pasteSource(actions, selected)
      return
    }
    if (e.ctrlKey && !e.shiftKey && !e.altKey && key === 'a') {
      e.preventDefault()
      onSelectAll(sources.filter((s) => s.visible && !s.locked).map((s) => s.id))
      return
    }
    if (!selected) return
    if (e.ctrlKey && !e.shiftKey && !e.altKey) {
      const commands: Record<string, () => void> = {
        c: () => copySource(actions, selected),
        e: () => onTool('transform', selected.id),
        r: () => transform(actions, selected, 'reset'),
        f: () => transform(actions, selected, 'fit'),
        s: () => transform(actions, selected, 'stretch'),
        d: () => transform(actions, selected, 'center')
      }
      if (commands[key]) {
        e.preventDefault()
        commands[key]()
        return
      }
    }
    if (e.key === 'F2') {
      e.preventDefault()
      onRename(selected.id)
      return
    }
    if (e.key === 'Escape') {
      onSelect(null)
      return
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault()
      remove(actions, selected)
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
    const movable = (several ? chosen : [selected]).filter((s) => !s.locked)
    if (!move || !movable.length) return
    e.preventDefault()
    edit(
      patchSources(
        view,
        view.activeSceneId,
        Object.fromEntries(movable.map((s) => [s.id, { x: s.x + move[0], y: s.y + move[1] }]))
      )
    )
  }

  const place = (box: Box & { rotation?: number }): CSSProperties => ({
    left: box.x * scale,
    top: box.y * scale,
    width: box.width * scale,
    height: box.height * scale,
    transform: box.rotation ? `rotate(${box.rotation}deg)` : undefined
  })

  // Sources that should be on screen but have nothing to show yet.
  const waiting = sources.filter((s) => s.visible && compositor.infoFor(s).status !== 'ok')

  return (
    <div className="preview studio-preview" ref={frameRef}>
      <div
        ref={stageRef}
        className={`studio-stage${quality === 'off' ? ' unshown' : ''}`}
        data-note={quality === 'off' ? 'The preview is switched off to save work. Your stream is not affected.' : undefined}
        tabIndex={0}
        style={{ left: fit.x, top: fit.y, width: fit.width, height: fit.height }}
        onPointerDown={startMove}
        onDoubleClick={(e) => {
          const point = toCanvas(e.clientX, e.clientY)
          const hit = hitTest(scene, point.x, point.y)
          if (hit) onEdit(hit.id)
        }}
        onKeyDown={onKeyDown}
        onContextMenu={(e) => {
          e.preventDefault()
          stageRef.current?.focus()
          const point = toCanvas(e.clientX, e.clientY)
          // What is under the pointer, front-most first. Right-clicking one of
          // several selected sources keeps them all selected; anything else is
          // selected by itself.
          const hit = hitTest(scene, point.x, point.y)
          const kept = several && !!hit && chosen.some((s) => s.id === hit.id)
          if (!kept) onSelect(hit?.id ?? null)
          setMenu({
            x: e.clientX,
            y: e.clientY,
            items: sourceMenu(kept ? actions : { ...actions, selection: hit ? [hit.id] : [] }, hit)
          })
        }}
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

        {several &&
          chosen
            .filter((s) => s.id !== selected?.id)
            .map((s) => (
              <div key={s.id} className={`studio-selection ${s.locked ? 'locked' : ''}`} style={place(s)} />
            ))}

        {selected && (
          <div
            className={`studio-selection ${selected.locked ? 'locked' : ''} ${cropping ? 'cropping' : ''}`}
            style={place(selected)}
          >
            {!selected.locked && !several && (
              <>
                {RESIZE_HANDLES.map((h) => (
                  <span
                    key={h}
                    className={`studio-handle ${h}`}
                    title={
                      canCrop(selected.kind) ? 'Drag to resize - hold Alt or Ctrl to crop' : undefined
                    }
                    onPointerDown={startResize(h)}
                  />
                ))}
                <span
                  className="studio-rotate"
                  title="Drag to rotate - hold Shift for steps of 15 degrees"
                  onPointerDown={startRotate}
                />
              </>
            )}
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
          <button className="btn" onClick={onImport}>
            Import from Streamlabs
          </button>
          <p>
            Add a game, a display, a webcam, an overlay or a chat box. What you arrange here is
            exactly what goes out to every destination.
          </p>
        </div>
      )}

      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}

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
