import { useEffect, useState } from 'react'
import { motion } from 'framer-motion'
import type { SlobsCollection, SlobsReport } from '@shared/slobs'
import { applySlobsImport } from '@shared/slobs'
import type { StudioConfig } from '@shared/studio'
import { CheckIcon, CloseIcon, ImportIcon } from '../icons'

interface Props {
  /** The studio itself, not the draft: an import becomes a scene collection. */
  studio: StudioConfig
  onClose: () => void
  onImported: (next: StudioConfig) => void
}

function Tick({
  on,
  onClick,
  title,
  description
}: {
  on: boolean
  onClick: () => void
  title: string
  description: string
}) {
  return (
    <div className="check" onClick={onClick}>
      <div className={`checkbox ${on ? 'on' : ''}`}>{on && <CheckIcon size={12} />}</div>
      <div className="check-text">
        <div className="t">{title}</div>
        <div className="d">{description}</div>
      </div>
    </div>
  )
}

const fileName = (file: string): string => file.split(/[\\/]/).pop() ?? file

/**
 * Brings a scene collection over from Streamlabs Desktop: the scenes, where
 * everything sits in them, the overlay files, the mixer and the transition.
 * It arrives as a scene collection of its own, so nothing already here is
 * changed and it can simply be removed again.
 */
export default function ImportModal({ studio, onClose, onImported }: Props) {
  const [found, setFound] = useState<SlobsCollection[] | null>(null)
  const [file, setFile] = useState('')
  const [name, setName] = useState('')
  const [nativeWidgets, setNativeWidgets] = useState(false)
  const [channels, setChannels] = useState(true)
  const [transition, setTransition] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [report, setReport] = useState<SlobsReport | null>(null)

  useEffect(() => {
    void window.hydracast
      .listSlobsCollections()
      .then((list) => {
        setFound(list)
        if (list[0]) {
          setFile(list[0].file)
          setName(list[0].name)
        }
      })
      .catch(() => setFound([]))
  }, [])

  const choose = (collection: SlobsCollection): void => {
    setFile(collection.file)
    setName(collection.name)
    setError('')
  }

  const browse = async (): Promise<void> => {
    const picked = await window.hydracast.pickSlobsCollection()
    if (!picked) return
    setFile(picked)
    setName(found?.find((c) => c.file === picked)?.name ?? 'Streamlabs')
    setError('')
  }

  const run = async (): Promise<void> => {
    if (!file || busy) return
    setBusy(true)
    setError('')
    const { result, error: failed } = await window.hydracast.importSlobsCollection(file, name || 'Streamlabs', {
      nativeWidgets
    })
    setBusy(false)
    if (!result || failed) {
      setError(failed || 'That collection could not be read')
      return
    }
    if (!result.scenes.length) {
      setError('That collection has no scenes in it')
      return
    }
    onImported(applySlobsImport(studio, result, { channels, transition }, () => crypto.randomUUID()))
    setReport(result.report)
  }

  const listed = !!found?.some((c) => c.file === file)

  return (
    <motion.div className="overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
      <motion.div
        className="modal import-modal"
        initial={{ opacity: 0, y: 24, scale: 0.97 }}
        animate={{ opacity: 1, y: 0, scale: 1 }}
        exit={{ opacity: 0, y: 14, scale: 0.98 }}
        transition={{ type: 'spring', stiffness: 320, damping: 30 }}
      >
        <div className="modal-head">
          <h2>Import from Streamlabs</h2>
          <div className="spacer" />
          <button className="btn icon ghost" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>

        {report ? (
          <div className="modal-body">
            <div className="import-done">
              <CheckIcon size={18} />
              <span>
                {report.scenes} scene{report.scenes === 1 ? '' : 's'} and {report.sources} source
                {report.sources === 1 ? '' : 's'} are in a new scene collection, which is now the one in use.
              </span>
            </div>
            {report.notes.length > 0 && (
              <>
                <div className="section-label">Worth a look</div>
                <ul className="import-list">
                  {report.notes.map((note) => (
                    <li key={note}>{note}</li>
                  ))}
                </ul>
              </>
            )}
            {report.skipped.length > 0 && (
              <>
                <div className="section-label">Left behind</div>
                <div className="hint" style={{ marginBottom: 6 }}>
                  Hydracast has nothing to match these, so they were not brought over.
                </div>
                <ul className="import-list">
                  {report.skipped.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </>
            )}
            <div className="hint" style={{ marginTop: 12 }}>
              Windows, games and videos take their final size the first time their scene is shown,
              once Hydracast has seen how big they are. Your other scenes are untouched: switch back
              to them with the collection picker at the top of Scenes.
            </div>
          </div>
        ) : (
          <div className="modal-body">
            <div className="section-label">Scene collection</div>
            {found === null ? (
              <div className="hint">Looking for Streamlabs Desktop on this PC...</div>
            ) : found.length === 0 ? (
              <div className="hint">
                No Streamlabs scene collections were found on this PC. If you have one from another
                PC, copy its file from <span className="mono">%APPDATA%\slobs-client\SceneCollections</span>{' '}
                there and choose it below. The overlay files it uses stay behind unless that folder's{' '}
                <span className="mono">Media</span> comes along at the same path.
              </div>
            ) : (
              <div className="import-collections">
                {found.map((c) => (
                  <button
                    key={c.file}
                    className={`import-collection ${c.file === file ? 'on' : ''}`}
                    onClick={() => choose(c)}
                  >
                    <span className={`studio-check ${c.file === file ? 'on' : ''}`} />
                    <span className="t">{c.name}</span>
                    {c.active && <span className="studio-flag quiet">open in Streamlabs</span>}
                    <span className="hint">
                      {c.scenes} scene{c.scenes === 1 ? '' : 's'}, {c.sources} source{c.sources === 1 ? '' : 's'} -
                      changed {new Date(c.modified).toLocaleDateString()}
                    </span>
                  </button>
                ))}
              </div>
            )}
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 10 }}>
              <button className="btn sm" onClick={() => void browse()}>
                Choose a file...
              </button>
              {file && !listed && <span className="hint mono">{fileName(file)}</span>}
            </div>

            <div className="field" style={{ marginTop: 16 }}>
              <label>Name it</label>
              <input className="input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
            </div>

            <div className="section-label">What to bring</div>
            <Tick
              on={channels}
              onClick={() => setChannels((v) => !v)}
              title="Its speakers and microphones, on the mixer"
              description="With their volume, mute, gain, noise gate and compressor. Skipped where the mixer already has that device."
            />
            <Tick
              on={transition}
              onClick={() => setTransition((v) => !v)}
              title="Its scene transition"
              description="A stinger comes with its video. This replaces the transition you have now."
            />
            <Tick
              on={nativeWidgets}
              onClick={() => setNativeWidgets((v) => !v)}
              title="Swap Streamlabs' widgets for Hydracast's own"
              description="The alert box, chat box, event list and viewer count. Off, they stay exactly as they look now and keep running through your Streamlabs account. On, they no longer need it, but take Hydracast's look until you restyle them."
            />

            {error && (
              <div className="hint" style={{ marginTop: 12, color: 'var(--live)' }}>
                {error}
              </div>
            )}
            <div className="hint" style={{ marginTop: 12 }}>
              Streamlabs does not need to be open, and nothing in it is changed. The videos and
              pictures the scenes use are copied, so they go on working if Streamlabs is uninstalled.
            </div>
          </div>
        )}

        <div className="modal-foot">
          <div className="spacer" />
          {report ? (
            <button className="btn primary" onClick={onClose}>
              <CheckIcon />
              Done
            </button>
          ) : (
            <>
              <button className="btn ghost" onClick={onClose}>
                Cancel
              </button>
              <button className="btn primary" disabled={!file || busy} onClick={() => void run()}>
                <ImportIcon size={14} />
                {busy ? 'Importing...' : 'Import'}
              </button>
            </>
          )}
        </div>
      </motion.div>
    </motion.div>
  )
}
