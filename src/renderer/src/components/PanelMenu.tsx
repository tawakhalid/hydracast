import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import type { PanelId, PanelState } from '@shared/types'
import { PANEL_TITLES } from '@shared/types'
import { CheckIcon, PlusIcon } from '../icons'

interface Props {
  panels: PanelState[]
  onToggle: (id: PanelId, visible: boolean) => void
}

/**
 * Brings back a panel that was hidden, or hides one that is showing.
 *
 * Hiding lives on each panel's title bar in edit mode; without this there was
 * no way back short of throwing the whole arrangement away for the Default.
 */
export default function PanelMenu({ panels, onToggle }: Props) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const hidden = panels.filter((p) => !p.visible).length

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent): void => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [open])

  return (
    <div className="layout-menu" ref={rootRef}>
      <button
        className={`btn sm ghost ${open ? 'active' : ''}`}
        onClick={() => setOpen((v) => !v)}
        title="Add or remove panels"
      >
        <PlusIcon size={13} />
        Panels
        {hidden > 0 && <span className="panel-menu-count">{hidden}</span>}
      </button>

      <AnimatePresence>
        {open && (
          <motion.div
            className="layout-pop panel-menu-pop"
            initial={{ opacity: 0, y: -6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -6, scale: 0.98 }}
            transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
          >
            <div className="layout-pop-label">Panels</div>
            {(Object.keys(PANEL_TITLES) as PanelId[]).map((id) => {
              const shown = panels.find((p) => p.id === id)?.visible ?? false
              return (
                <div key={id} className="layout-row">
                  <button
                    className="layout-pick"
                    onClick={() => onToggle(id, !shown)}
                    title={shown ? `Hide ${PANEL_TITLES[id]}` : `Add ${PANEL_TITLES[id]} back`}
                  >
                    <span className="layout-tick">{shown && <CheckIcon size={11} />}</span>
                    {PANEL_TITLES[id]}
                    {!shown && <span className="layout-lock">hidden</span>}
                  </button>
                </div>
              )
            })}
            <div className="layout-hint">
              A panel comes back where it was. Use the pen to drag it somewhere else.
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}
