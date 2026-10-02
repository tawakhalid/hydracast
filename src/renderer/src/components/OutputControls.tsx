import { useEffect, useState } from 'react'
import type { RecordingState } from '@shared/recording'
import { CloseIcon, FolderIcon, RefreshIcon } from '../icons'

interface Props {
  state: RecordingState
  onToast: (text: string, kind?: 'ok' | 'err') => void
}

const clock = (ms: number): string => {
  const sec = Math.max(0, Math.floor(ms / 1000))
  const two = (n: number): string => String(n).padStart(2, '0')
  const h = Math.floor(sec / 3600)
  return `${h ? `${h}:` : ''}${two(Math.floor((sec % 3600) / 60))}:${two(sec % 60)}`
}

/**
 * Record and replay, beside Go live. Both work with or without a broadcast:
 * they take the same stream the destinations would get.
 */
export default function OutputControls({ state, onToast }: Props) {
  const [, setNow] = useState(0)
  const [saving, setSaving] = useState(false)

  // Ticks the recording clock.
  useEffect(() => {
    if (!state.recording) return
    const timer = setInterval(() => setNow((n) => n + 1), 500)
    return () => clearInterval(timer)
  }, [state.recording])

  const saveReplay = async (): Promise<void> => {
    setSaving(true)
    const file = await window.hydracast.saveReplay()
    setSaving(false)
    if (!file) onToast('The replay could not be saved - see Logs', 'err')
  }

  return (
    <div className="outputs">
      <button
        className={`btn output ${state.recording ? 'recording' : ''}`}
        title={
          state.recording
            ? `Recording to ${state.file} - click to stop`
            : state.error || 'Record to a file. Works with or without going live.'
        }
        onClick={() => {
          if (state.recording) void window.hydracast.stopRecording()
          else {
            void window.hydracast.startRecording()
            onToast('Recording')
          }
        }}
      >
        <span className="rec-dot" />
        {!state.recording
          ? 'Rec'
          : state.recordingStartedAt
            ? clock(Date.now() - state.recordingStartedAt)
            : 'Starting...'}
      </button>

      {state.replayActive ? (
        <>
          <button
            className="btn output replay-on"
            disabled={saving}
            title="Save what the replay buffer holds to a file"
            onClick={() => void saveReplay()}
          >
            <RefreshIcon size={13} />
            {saving ? 'Saving...' : 'Save replay'}
          </button>
          <button
            className="btn icon output"
            title="Switch the replay buffer off"
            onClick={() => void window.hydracast.stopReplay()}
          >
            <CloseIcon size={13} />
          </button>
        </>
      ) : (
        <button
          className="btn output"
          title="Replay buffer: keeps the last moments of the stream so you can save them after something happens"
          onClick={() => {
            void window.hydracast.startReplay()
            onToast('Replay buffer on')
          }}
        >
          <RefreshIcon size={13} />
          Replay
        </button>
      )}

      <button
        className="btn icon output"
        title="Open the folder recordings and replays are saved to"
        onClick={() => window.hydracast.revealRecording()}
      >
        <FolderIcon size={14} />
      </button>
    </div>
  )
}
