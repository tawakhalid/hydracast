import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { CheckIcon, ChevronIcon } from '../icons'

export interface MenuItem {
  label: string
  onClick?: () => void
  disabled?: boolean
  /** Shown at the right, e.g. "Ctrl+C". */
  shortcut?: string
  danger?: boolean
  /** Draws a tick beside the item; `false` leaves room for one. */
  checked?: boolean
  /** A submenu, opened by resting on the item. */
  items?: MenuEntry[]
}

export type MenuEntry = MenuItem | 'separator'

export interface MenuState {
  x: number
  y: number
  items: MenuEntry[]
}

const ROW = 28

function MenuList({
  items,
  onClose,
  flip
}: {
  items: MenuEntry[]
  onClose: () => void
  /** Submenus open to the left, for a menu near the right edge of the window. */
  flip: boolean
}) {
  const [open, setOpen] = useState<{ index: number; up: boolean } | null>(null)
  const ticks = items.some((item) => item !== 'separator' && item.checked !== undefined)

  return (
    <>
      {items.map((item, index) => {
        if (item === 'separator') return <div key={index} className="menu-sep" />
        const sub = item.items
        return (
          <div
            key={index}
            className={`menu-item ${item.disabled ? 'disabled' : ''} ${item.danger ? 'danger' : ''} ${
              open?.index === index ? 'open' : ''
            }`}
            onPointerEnter={(e) => {
              if (!sub || item.disabled) {
                setOpen(null)
                return
              }
              // A submenu that would run off the bottom grows upwards instead.
              const top = e.currentTarget.getBoundingClientRect().top
              setOpen({ index, up: top + sub.length * ROW + 16 > window.innerHeight })
            }}
            onClick={(e) => {
              e.stopPropagation()
              if (item.disabled || sub) return
              onClose()
              item.onClick?.()
            }}
          >
            {ticks && <span className="menu-tick">{item.checked && <CheckIcon size={12} />}</span>}
            <span className="menu-label">{item.label}</span>
            {item.shortcut && <span className="menu-shortcut">{item.shortcut}</span>}
            {sub && (
              <span className="menu-more">
                <ChevronIcon size={12} />
              </span>
            )}
            {sub && open?.index === index && (
              <div className={`menu sub ${flip ? 'flip' : ''} ${open.up ? 'up' : ''}`}>
                <MenuList items={sub} onClose={onClose} flip={flip} />
              </div>
            )}
          </div>
        )
      })}
    </>
  )
}

/**
 * A right-click menu at a point on screen. It is drawn in the document body,
 * so a panel that clips or transforms its contents cannot cut it off.
 */
export default function ContextMenu({ menu, onClose }: { menu: MenuState; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [place, setPlace] = useState({ left: menu.x, top: menu.y, flip: false })

  // Pulled back inside the window once its size is known.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const { width, height } = el.getBoundingClientRect()
    const left = Math.max(4, Math.min(menu.x, window.innerWidth - width - 4))
    const top = Math.max(4, Math.min(menu.y, window.innerHeight - height - 4))
    setPlace({ left, top, flip: left + width * 2 > window.innerWidth })
  }, [menu])

  useEffect(() => {
    const away = (e: Event): void => {
      if (ref.current && e.target instanceof Node && ref.current.contains(e.target)) return
      onClose()
    }
    const key = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('pointerdown', away, true)
    window.addEventListener('wheel', away, true)
    window.addEventListener('keydown', key)
    window.addEventListener('blur', onClose)
    window.addEventListener('resize', onClose)
    return () => {
      window.removeEventListener('pointerdown', away, true)
      window.removeEventListener('wheel', away, true)
      window.removeEventListener('keydown', key)
      window.removeEventListener('blur', onClose)
      window.removeEventListener('resize', onClose)
    }
  }, [onClose])

  return createPortal(
    <div
      ref={ref}
      className="menu"
      style={{ left: place.left, top: place.top }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <MenuList items={menu.items} onClose={onClose} flip={place.flip} />
    </div>,
    document.body
  )
}
