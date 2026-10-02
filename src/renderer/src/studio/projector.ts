import type { DisplayInfo } from '@shared/studio'
import { compositor } from './compositor'

/**
 * Projectors: the stream's picture in a window of its own, or filling a
 * monitor - for a second screen, a capture card going the other way, or a
 * window another program can share.
 *
 * A projector is a blank window this one opens and then fills with a video of
 * the canvas, so it shows exactly what is on air with no second compositor.
 */

let displays: DisplayInfo[] = []

/** Reads the monitors again; the menu shows whatever was found last time. */
export function refreshDisplays(): void {
  void window.hydracast
    .listDisplays()
    .then((found) => {
      displays = found
    })
    .catch(() => undefined)
}

export const knownDisplays = (): DisplayInfo[] => displays

/** `which` is what is on air, or what studio mode is arranging. */
export function openProjector(which: 'program' | 'preview', displayId: number | null): boolean {
  // The name tells the main process where to put it: see its window-open handler.
  const projector = window.open('about:blank', `projector:${displayId ?? 'window'}:${Date.now()}`)
  if (!projector) return false
  const canvas = which === 'preview' ? compositor.draftCanvas : compositor.canvas
  const stream = canvas.captureStream()
  const doc = projector.document
  doc.title = which === 'preview' ? 'Hydracast - studio preview' : 'Hydracast - on air'
  doc.body.style.cssText = 'margin:0;background:#000;overflow:hidden'

  const video = doc.createElement('video')
  video.muted = true
  video.autoplay = true
  video.playsInline = true
  video.style.cssText = 'display:block;width:100vw;height:100vh;object-fit:contain;background:#000'
  video.srcObject = stream
  doc.body.appendChild(video)
  void video.play().catch(() => undefined)

  const stop = (): void => stream.getTracks().forEach((track) => track.stop())
  const close = (): void => {
    stop()
    projector.close()
  }
  // Fullscreen has no title bar to close it with.
  doc.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') close()
  })
  doc.addEventListener('dblclick', close)
  projector.addEventListener('beforeunload', stop)
  return true
}
