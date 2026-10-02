import { useEffect, useRef } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from 'react'
import { motion } from 'framer-motion'
import type { BrowserInput, SceneSource } from '@shared/studio'
import { compositor } from '../studio/compositor'
import { CheckIcon, CloseIcon, RefreshIcon } from '../icons'

interface Props {
  source: SceneSource
  onClose: () => void
}

/** A key as the page's side of Electron names it. */
function keyCodeOf(key: string): string | null {
  if (key.length === 1) return key === ' ' ? 'Space' : key
  const named: Record<string, string> = {
    Enter: 'Enter',
    Backspace: 'Backspace',
    Tab: 'Tab',
    Escape: 'Escape',
    Delete: 'Delete',
    Home: 'Home',
    End: 'End',
    PageUp: 'PageUp',
    PageDown: 'PageDown',
    ArrowUp: 'Up',
    ArrowDown: 'Down',
    ArrowLeft: 'Left',
    ArrowRight: 'Right'
  }
  return named[key] ?? null
}

const modifiersOf = (e: { shiftKey: boolean; ctrlKey: boolean; altKey: boolean }): string[] => [
  ...(e.shiftKey ? ['shift'] : []),
  ...(e.ctrlKey ? ['control'] : []),
  ...(e.altKey ? ['alt'] : [])
]

/**
 * A browser source's page, live, to click and type into: logging in to an
 * overlay service, pressing play on a video, dismissing a cookie banner.
 *
 * The page itself runs off screen in the main process. What is shown here is
 * the picture it paints, and what is done here is passed on to it.
 */
export default function InteractModal({ source, onClose }: Props) {
  const ref = useRef<HTMLCanvasElement>(null)
  const page = compositor.page(source)
  const key = page?.key ?? null

  useEffect(() => {
    let frame = 0
    const tick = (): void => {
      const canvas = ref.current
      const current = compositor.page(source)
      if (canvas && current) {
        if (canvas.width !== current.canvas.width) canvas.width = current.canvas.width
        if (canvas.height !== current.canvas.height) canvas.height = current.canvas.height
        const ctx = canvas.getContext('2d')!
        ctx.clearRect(0, 0, canvas.width, canvas.height)
        ctx.drawImage(current.canvas, 0, 0)
      }
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    ref.current?.focus()
    return () => cancelAnimationFrame(frame)
    // The source is looked up afresh each frame; only its identity matters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source.id])

  const send = (event: BrowserInput): void => {
    if (key) window.hydracast.browserInput(key, event)
  }

  /** Where on the page a point of the canvas as shown is. */
  const at = (e: { clientX: number; clientY: number }): { x: number; y: number } => {
    const canvas = ref.current!
    const rect = canvas.getBoundingClientRect()
    return {
      x: ((e.clientX - rect.left) * canvas.width) / Math.max(1, rect.width),
      y: ((e.clientY - rect.top) * canvas.height) / Math.max(1, rect.height)
    }
  }

  const button = (e: ReactMouseEvent): BrowserInput['button'] =>
    e.button === 2 ? 'right' : e.button === 1 ? 'middle' : 'left'

  const onKey = (type: 'keyDown' | 'keyUp') => (e: ReactKeyboardEvent) => {
    const keyCode = keyCodeOf(e.key)
    if (!keyCode) return
    e.preventDefault()
    e.stopPropagation()
    const modifiers = modifiersOf(e)
    send({ type, keyCode, modifiers })
    // A printable key is also what gets typed.
    if (type === 'keyDown' && e.key.length === 1 && !e.ctrlKey && !e.altKey) {
      send({ type: 'char', keyCode: e.key, modifiers })
    }
  }

  return (
    <motion.div className="overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <motion.div
        className="modal interact-modal"
        initial={{ opacity: 0, y: 24, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 14, scale: 0.98 }}
        transition={{ type: 'spring', stiffness: 320, damping: 30 }}
      >
        <div className="modal-head">
          <h2>Interact - {source.name}</h2>
          <div className="spacer" />
          <button className="btn icon ghost" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>

        <div className="modal-body">
          {page ? (
            <canvas
              ref={ref}
              className="interact-page"
              tabIndex={0}
              onMouseDown={(e) => {
                e.currentTarget.focus()
                send({ type: 'mouseDown', ...at(e), button: button(e), clickCount: e.detail || 1, modifiers: modifiersOf(e) })
              }}
              onMouseUp={(e) =>
                send({ type: 'mouseUp', ...at(e), button: button(e), clickCount: e.detail || 1, modifiers: modifiersOf(e) })
              }
              onMouseMove={(e) => send({ type: 'mouseMove', ...at(e), modifiers: modifiersOf(e) })}
              onWheel={(e) => send({ type: 'mouseWheel', ...at(e), deltaX: -e.deltaX, deltaY: -e.deltaY })}
              onContextMenu={(e) => e.preventDefault()}
              onKeyDown={onKey('keyDown')}
              onKeyUp={onKey('keyUp')}
            />
          ) : (
            <div className="hint">
              This page is not open. A browser source is only loaded while its scene is being shown,
              so switch to that scene and try again.
            </div>
          )}
          <div className="hint" style={{ marginTop: 10 }}>
            Click and type here as you would in a browser. What you see is what is on stream, so
            anything you type is visible to your audience while this scene is live.
          </div>
        </div>

        <div className="modal-foot">
          <button className="btn ghost" onClick={() => compositor.refresh(source)}>
            <RefreshIcon size={13} />
            Refresh page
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
