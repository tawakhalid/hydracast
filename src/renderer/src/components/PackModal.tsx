import { useState } from 'react'
import { motion } from 'framer-motion'
import type { StudioConfig } from '@shared/studio'
import { TRANSITIONS } from '@shared/studio'
import type { Pack } from '@shared/pack'
import { buildPack, installPack } from '@shared/pack'
import { CheckIcon, CloseIcon, ExportIcon, ImportIcon } from '../icons'

/** A pack that has been read from disk and is waiting to be installed. */
export interface OpenedPack {
  ticket: string
  pack: Pack
  bytes: number
}

interface Props {
  /** The studio as the editor sees it. */
  studio: StudioConfig
  /** The pack being installed, or null to export one. */
  opened: OpenedPack | null
  onClose: () => void
  /** The studio with the pack's scenes added. */
  onInstalled: (next: StudioConfig, pack: Pack) => void
  onToast: (text: string, kind?: 'ok' | 'err') => void
}

const megabytes = (bytes: number): string =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`

function Tick({ on, onClick, title, sub }: { on: boolean; onClick: () => void; title: string; sub?: string }) {
  return (
    <div className="check" onClick={onClick}>
      <div className={`checkbox ${on ? 'on' : ''}`}>{on && <CheckIcon size={12} />}</div>
      <div className="check-text">
        <div className="t">{title}</div>
        {sub && <div className="d">{sub}</div>}
      </div>
    </div>
  )
}

/**
 * Exports scenes as a pack, or shows a pack that was opened and installs it.
 * One dialog for both because they are the two ends of the same file.
 */
export default function PackModal({ studio, opened, onClose, onInstalled, onToast }: Props) {
  const [name, setName] = useState('')
  const [author, setAuthor] = useState('')
  const [description, setDescription] = useState('')
  const [chosen, setChosen] = useState<string[]>(studio.scenes.map((s) => s.id))
  const [withTransition, setWithTransition] = useState(true)
  const [busy, setBusy] = useState(false)

  const pack = opened?.pack ?? null
  const transitionName = (kind: string): string =>
    TRANSITIONS.find((t) => t.value === kind)?.label.toLowerCase() ?? kind

  const close = (): void => {
    if (opened) window.hydracast.discardPack(opened.ticket)
    onClose()
  }

  const exportPack = async (): Promise<void> => {
    setBusy(true)
    try {
      const built = buildPack(studio, chosen, { name, author, description }, withTransition)
      const result = await window.hydracast.exportPack(built.pack, built.files)
      if (!result) return
      if (result.error) {
        onToast(result.error, 'err')
        return
      }
      onToast(
        result.missing.length
          ? `Pack exported without ${result.missing.length} file(s) that could not be read`
          : `Exported ${built.pack.name}`,
        result.missing.length ? 'err' : 'ok'
      )
      onClose()
    } catch (err) {
      onToast((err as Error).message, 'err')
    } finally {
      setBusy(false)
    }
  }

  const install = async (): Promise<void> => {
    if (!opened) return
    setBusy(true)
    try {
      const result = await window.hydracast.installPack(opened.ticket)
      if (result.error) {
        onToast(result.error, 'err')
        return
      }
      onInstalled(
        installPack(studio, opened.pack, result.paths, () => crypto.randomUUID(), withTransition),
        opened.pack
      )
    } catch (err) {
      onToast((err as Error).message, 'err')
    } finally {
      setBusy(false)
    }
  }

  // Pages a pack would open, shown before it is installed rather than after.
  const pages = pack
    ? [
        ...new Set(
          pack.scenes
            .flatMap((scene) => scene.sources)
            .filter((s) => s.kind === 'browser' && /^https?:\/\//i.test(s.url ?? ''))
            .map((s) => {
              try {
                return new URL(s.url!).host
              } catch {
                return ''
              }
            })
            .filter(Boolean)
        )
      ]
    : []

  return (
    <motion.div
      className="overlay"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <motion.div
        className="modal pack-modal"
        initial={{ opacity: 0, y: 24, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 14, scale: 0.98 }}
        transition={{ type: 'spring', stiffness: 320, damping: 30 }}
      >
        <div className="modal-head">
          <h2>{pack ? `Install ${pack.name}` : 'Export a pack'}</h2>
          <div className="spacer" />
          <button className="btn icon ghost" onClick={close}>
            <CloseIcon />
          </button>
        </div>

        <div className="modal-body">
          {pack ? (
            <div className="source-form">
              <div className="pack-summary wide">
                <div className="pack-name">{pack.name}</div>
                <div className="hint">
                  {pack.author ? `by ${pack.author} - ` : ''}
                  {pack.canvas.width}x{pack.canvas.height} - {Object.keys(pack.assets).length} file(s) -{' '}
                  {megabytes(opened!.bytes)}
                </div>
                {pack.description && <p>{pack.description}</p>}
              </div>

              <div className="field wide">
                <label>Scenes it adds - {pack.scenes.length}</label>
                <div className="file-list">
                  {pack.scenes.map((scene) => (
                    <div key={scene.id} className="file-row">
                      <span>{scene.name}</span>
                      <span className="hint">
                        {scene.sources.filter((s) => s.kind !== 'folder').length} source(s)
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              {pack.transition && (
                <div className="field wide">
                  <Tick
                    on={withTransition}
                    onClick={() => setWithTransition((v) => !v)}
                    title={`Use its scene transition - ${transitionName(pack.transition.kind)}`}
                    sub="Replaces the transition you have now"
                  />
                </div>
              )}

              <div className="hint wide" style={{ gridColumn: '1 / -1' }}>
                The scenes are added beside your own and scaled to your canvas; nothing you have is
                changed and the scene on air stays on air. Captures and cameras arrive empty - point
                them at your own windows and devices.
                {pages.length > 0 && ` This pack opens pages from: ${pages.join(', ')}.`}
              </div>
            </div>
          ) : (
            <div className="source-form">
              <div className="field">
                <label>Pack name</label>
                <input
                  className="input"
                  placeholder="Neon overlay"
                  value={name}
                  maxLength={80}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>
              <div className="field">
                <label>Made by</label>
                <input
                  className="input"
                  value={author}
                  maxLength={80}
                  onChange={(e) => setAuthor(e.target.value)}
                />
              </div>
              <div className="field wide">
                <label>Description</label>
                <textarea
                  className="input"
                  rows={2}
                  maxLength={600}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                />
              </div>
              <div className="field wide">
                <label>Scenes to include</label>
                <div className="pack-scenes">
                  {studio.scenes.map((scene) => {
                    const on = chosen.includes(scene.id)
                    return (
                      <Tick
                        key={scene.id}
                        on={on}
                        onClick={() =>
                          setChosen(on ? chosen.filter((id) => id !== scene.id) : [...chosen, scene.id])
                        }
                        title={scene.name}
                        sub={`${scene.sources.filter((s) => s.kind !== 'folder').length} source(s)`}
                      />
                    )
                  })}
                </div>
              </div>
              {studio.transition.kind !== 'cut' && (
                <div className="field wide">
                  <Tick
                    on={withTransition}
                    onClick={() => setWithTransition((v) => !v)}
                    title={`Include the scene transition - ${transitionName(studio.transition.kind)}`}
                  />
                </div>
              )}
              <div className="hint wide" style={{ gridColumn: '1 / -1' }}>
                The images, videos and sounds these scenes use are copied into the pack, so it works
                on another PC. Which window, display, camera or microphone you capture is left out.
              </div>
            </div>
          )}
        </div>

        <div className="modal-foot">
          <div className="spacer" />
          <button className="btn ghost" onClick={close}>
            Cancel
          </button>
          {pack ? (
            <button className="btn primary" disabled={busy} onClick={() => void install()}>
              <ImportIcon size={14} />
              {busy ? 'Installing...' : 'Add to my scenes'}
            </button>
          ) : (
            <button
              className="btn primary"
              disabled={busy || !chosen.length || !name.trim()}
              onClick={() => void exportPack()}
            >
              <ExportIcon size={14} />
              {busy ? 'Exporting...' : 'Export'}
            </button>
          )}
        </div>
      </motion.div>
    </motion.div>
  )
}
