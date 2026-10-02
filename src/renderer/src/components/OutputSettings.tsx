import { useEffect, useState } from 'react'
import type { AppConfig, AppSettings } from '@shared/types'
import type { RecordingSettings } from '@shared/recording'
import {
  acceleratorOf,
  HOTKEY_ACTIONS,
  MAX_REPLAY_SECONDS,
  MIN_REPLAY_SECONDS,
  muteHotkey,
  RECORDING_FORMATS,
  sceneHotkey
} from '@shared/recording'
import { CheckIcon, CloseIcon } from '../icons'

interface Props {
  config: AppConfig
  onSettings: (patch: Partial<AppSettings>) => void
}

/**
 * One hotkey: click it and press the keys. While it listens the app lets go
 * of its global shortcuts, so pressing one that is already set shows up here
 * instead of firing.
 */
function HotkeyRow({
  label,
  value,
  clash,
  onChange
}: {
  label: string
  value: string
  /** What else this key is set to, if anything. */
  clash: string
  onChange: (accelerator: string) => void
}) {
  const [listening, setListening] = useState(false)

  useEffect(() => {
    if (!listening) return
    window.hydracast.suspendHotkeys(true)
    const onKey = (e: KeyboardEvent): void => {
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape') {
        setListening(false)
        return
      }
      const accelerator = acceleratorOf(e)
      if (!accelerator) return
      onChange(accelerator)
      setListening(false)
    }
    const stop = (): void => setListening(false)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('blur', stop)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('blur', stop)
      window.hydracast.suspendHotkeys(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listening])

  return (
    <div className="hotkey-row">
      <span className="hotkey-label">{label}</span>
      {clash && (
        <span className="studio-flag" title={`Also set for: ${clash}. Only one of them will work.`}>
          also used
        </span>
      )}
      <button
        className={`btn sm hotkey-key ${listening ? 'listening' : ''} ${value ? '' : 'unset'}`}
        onClick={() => setListening((l) => !l)}
        title="Click, then press the keys. Escape cancels."
      >
        {listening ? 'Press keys...' : value || 'Not set'}
      </button>
      <button
        className="btn icon sm ghost"
        title="Clear this hotkey"
        disabled={!value}
        onClick={() => onChange('')}
      >
        <CloseIcon size={12} />
      </button>
    </div>
  )
}

/** The Recording & hotkeys tab of the settings dialog. */
export default function OutputSettings({ config, onSettings }: Props) {
  const recording = config.settings.recording
  const hotkeys = config.settings.hotkeys
  const [folder, setFolder] = useState('')

  // Where recordings go when no folder has been chosen.
  useEffect(() => {
    void window.hydracast.recordingFolder().then(setFolder)
  }, [])

  const patch = (change: Partial<RecordingSettings>): void =>
    onSettings({ recording: { ...recording, ...change } })

  const setHotkey = (action: string, accelerator: string): void => {
    const next = { ...hotkeys }
    if (accelerator) next[action] = accelerator
    else delete next[action]
    onSettings({ hotkeys: next })
  }

  const actions: { id: string; label: string }[] = [
    ...HOTKEY_ACTIONS,
    ...config.studio.scenes.map((s) => ({ id: sceneHotkey(s.id), label: `Switch to scene: ${s.name}` })),
    ...config.studio.audio.channels.map((c) => ({ id: muteHotkey(c.id), label: `Mute / unmute: ${c.name}` }))
  ]
  const labelOf = (id: string): string => actions.find((a) => a.id === id)?.label ?? id
  const clashOf = (id: string): string => {
    const key = hotkeys[id]
    if (!key) return ''
    return Object.entries(hotkeys)
      .filter(([other, accelerator]) => other !== id && accelerator === key)
      .map(([other]) => labelOf(other))
      .join(', ')
  }

  const format = RECORDING_FORMATS.find((f) => f.value === recording.format)

  return (
    <>
      <div className="section-label">Recording</div>
      <div className="field">
        <label>Save recordings and replays to</label>
        <div style={{ display: 'flex', gap: 8 }}>
          <input className="input mono" readOnly value={recording.folder || folder} />
          <button
            className="btn"
            onClick={async () => {
              const picked = await window.hydracast.pickRecordingFolder()
              if (picked) patch({ folder: picked })
            }}
          >
            Browse
          </button>
          {recording.folder && (
            <button className="btn ghost" onClick={() => patch({ folder: '' })} title="Back to Videos\Hydracast">
              Default
            </button>
          )}
        </div>
      </div>
      <div className="row c2">
        <div className="field">
          <label>File format</label>
          <select
            className="input"
            value={recording.format}
            onChange={(e) => patch({ format: e.target.value as RecordingSettings['format'] })}
          >
            {RECORDING_FORMATS.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </select>
          {format && (
            <div className="hint" style={{ marginTop: 6 }}>
              {format.hint}
            </div>
          )}
        </div>
        <div className="field">
          <label>Replay buffer holds, seconds</label>
          <input
            className="input mono"
            type="number"
            min={MIN_REPLAY_SECONDS}
            max={MAX_REPLAY_SECONDS}
            step={5}
            value={recording.replaySeconds}
            onChange={(e) =>
              patch({
                replaySeconds: Math.min(
                  MAX_REPLAY_SECONDS,
                  Math.max(MIN_REPLAY_SECONDS, Math.round(Number(e.target.value) || MIN_REPLAY_SECONDS))
                )
              })
            }
          />
          <div className="hint" style={{ marginTop: 6 }}>
            Applies the next time the replay buffer is switched on.
          </div>
        </div>
      </div>
      {(
        [
          ['recordWithStream', 'Record whenever I go live', 'Starts with the broadcast and stops with it.'],
          [
            'replayWithStream',
            'Keep the replay buffer on whenever I am live',
            'So a replay can always be saved without remembering to switch it on.'
          ]
        ] as const
      ).map(([key, title, description]) => (
        <div key={key} className="check" onClick={() => patch({ [key]: !recording[key] })}>
          <div className={`checkbox ${recording[key] ? 'on' : ''}`}>
            {recording[key] && <CheckIcon size={12} />}
          </div>
          <div className="check-text">
            <div className="t">{title}</div>
            <div className="d">{description}</div>
          </div>
        </div>
      ))}
      <div className="hint" style={{ marginTop: 10 }}>
        A recording is the stream exactly as it is encoded, copied to a file, so it costs no extra
        CPU or GPU and matches the canvas size and bitrate set under Application.
      </div>

      <div className="section-label">Hotkeys</div>
      <div className="hint" style={{ marginBottom: 10 }}>
        These work while Hydracast is in the background, behind a game. A letter or number needs
        Ctrl or Alt with it; function keys and the number pad can be used alone.
      </div>
      <div className="hotkeys">
        {actions.map((action) => (
          <HotkeyRow
            key={action.id}
            label={action.label}
            value={hotkeys[action.id] ?? ''}
            clash={clashOf(action.id)}
            onChange={(accelerator) => setHotkey(action.id, accelerator)}
          />
        ))}
      </div>
    </>
  )
}
