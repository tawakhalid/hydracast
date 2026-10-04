import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { DragEvent as ReactDragEvent, ReactNode } from 'react'
import type {
  AudioChannel,
  AudioDevice,
  AudioFx,
  AudioMonitor,
  DropPlace,
  SceneSource,
  SceneTransition,
  SourceKind,
  StudioConfig
} from '@shared/studio'
import {
  activeScene,
  addCollection,
  addScene,
  collectionList,
  commitEdit,
  dropSource,
  duplicateScene,
  editedStudio,
  isDraftDirty,
  isVisual,
  leaveStudioMode,
  MAX_BOOST_DB,
  MAX_DELAY_MS,
  MAX_TRANSITION_MS,
  TRANSITIONS,
  forgetStinger,
  keepStinger,
  renameStinger,
  pickStinger,
  moveScene,
  moveSource,
  newAudioChannel,
  patchSource,
  patchSourceEverywhere,
  pushDraft,
  removeCollection,
  removeScene,
  renameCollection,
  renameScene,
  reorderSource,
  resetDraft,
  switchCollection
} from '@shared/studio'
import { compositor } from '../studio/compositor'
import type { EditHistory, SourceActions, SourceTool } from '../studio/sourceMenu'
import { groupIntoFolder, remove, sourceMenu, transform } from '../studio/sourceMenu'
import ContextMenu from './ContextMenu'
import type { MenuState } from './ContextMenu'
import {
  ArrowDownIcon,
  ArrowUpIcon,
  BellIcon,
  CameraIcon,
  ChatIcon,
  ChevronIcon,
  ClockIcon,
  CloseIcon,
  ColorIcon,
  FilmIcon,
  FolderIcon,
  GamepadIcon,
  GlobeIcon,
  LayersIcon,
  LogsIcon,
  SlidesIcon,
  EyeIcon,
  EyeOffIcon,
  ExportIcon,
  FitIcon,
  ImportIcon,
  ImageIcon,
  LockIcon,
  MicIcon,
  MonitorIcon,
  MutedIcon,
  PenIcon,
  PlusIcon,
  SlidersIcon,
  SpeakerIcon,
  TextIcon,
  TrashIcon,
  UnlockIcon,
  WindowIcon
} from '../icons'

interface Props {
  studio: StudioConfig
  /** The source selected last. */
  selectedId: string | null
  /** Every selected source. */
  selectedIds: string[]
  onSelect: (id: string | null, add?: boolean) => void
  onSelectAll: (ids: string[]) => void
  /** `immediate` writes the change out at once instead of a moment later. */
  onChange: (next: StudioConfig, immediate?: boolean) => void
  onAdd: () => void
  onEdit: (id: string) => void
  /** Opens a source in its properties, transform or filters dialog. */
  onTool: (tool: SourceTool, id: string) => void
  /** The source being renamed in the list, wherever the rename was asked for. */
  renamingSource: string | null
  onRenameSource: (id: string | null) => void
  history: EditHistory
  /** Turns the built-in studio on, from the notice shown while it is off. */
  onEnable: () => void
  /** Opens the dialog that exports scenes as a pack, or installs one. */
  onPack: (mode: 'export' | 'import') => void
  /** Opens the dialog that brings scenes over from Streamlabs. */
  onImport: () => void
}

export function SourceKindIcon({ kind, size = 14 }: { kind: SourceKind; size?: number }) {
  switch (kind) {
    case 'display':
      return <MonitorIcon size={size} />
    case 'window':
      return <WindowIcon size={size} />
    case 'camera':
      return <CameraIcon size={size} />
    case 'game':
      return <GamepadIcon size={size} />
    case 'image':
      return <ImageIcon size={size} />
    case 'slideshow':
      return <SlidesIcon size={size} />
    case 'media':
      return <FilmIcon size={size} />
    case 'text':
      return <TextIcon size={size} />
    case 'browser':
      return <GlobeIcon size={size} />
    case 'scene':
      return <LayersIcon size={size} />
    case 'folder':
      return <FolderIcon size={size} />
    case 'chat':
      return <ChatIcon size={size} />
    case 'events':
      return <LogsIcon size={size} />
    case 'alert':
      return <BellIcon size={size} />
    case 'viewers':
      return <EyeIcon size={size} />
    case 'label':
      return <ClockIcon size={size} />
    default:
      return <ColorIcon size={size} />
  }
}

const MONITOR_OPTIONS: { value: AudioMonitor; label: string }[] = [
  { value: 'off', label: 'Stream only' },
  { value: 'monitor', label: 'Monitor only - off the stream' },
  { value: 'both', label: 'Monitor and stream' }
]

const balanceLabel = (balance: number): string =>
  Math.abs(balance) < 0.005
    ? 'centre'
    : `${Math.round(Math.abs(balance) * 100)}% ${balance < 0 ? 'left' : 'right'}`

/** One labelled control in a strip's settings. */
function Setting({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="mixer-setting">
      <span>{label}</span>
      {children}
    </label>
  )
}

function Tick({ label, on, onClick }: { label: string; on: boolean; onClick: () => void }) {
  return (
    <button className="mixer-tick" onClick={onClick}>
      <span className={`studio-check ${on ? 'on' : ''}`} />
      {label}
    </button>
  )
}

/** The shaping every strip has: balance, mono, sync offset and monitoring. */
function FxSettings({ fx, onChange }: { fx: AudioFx; onChange: (patch: Partial<AudioFx>) => void }) {
  return (
    <>
      <Setting label={`Balance - ${balanceLabel(fx.balance)}`}>
        <input
          type="range"
          min={-1}
          max={1}
          step={0.05}
          value={fx.balance}
          onChange={(e) => onChange({ balance: Number(e.target.value) })}
          onDoubleClick={() => onChange({ balance: 0 })}
        />
      </Setting>
      <Setting label="Sync offset, ms">
        <input
          className="input sm mono"
          type="number"
          min={0}
          max={MAX_DELAY_MS}
          step={10}
          value={fx.delayMs}
          onChange={(e) =>
            onChange({ delayMs: Math.min(MAX_DELAY_MS, Math.max(0, Number(e.target.value) || 0)) })
          }
        />
      </Setting>
      <Setting label="Monitoring">
        <select
          className="input sm"
          value={fx.monitor}
          onChange={(e) => onChange({ monitor: e.target.value as AudioMonitor })}
        >
          {MONITOR_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </Setting>
      {fx.monitor !== 'off' && (
        <div className="hint">
          Plays through your default output. If that output is on the mixer, the stream hears this
          through it as well.
        </div>
      )}
      <Tick label="Downmix to mono" on={fx.mono} onClick={() => onChange({ mono: !fx.mono })} />
    </>
  )
}

/**
 * One strip of the mixer.
 *
 * The meter is driven straight from an animation frame into the element's
 * style. Routing thirty level readings a second through React state would
 * re-render the whole workspace for a bar a few pixels tall.
 */
function MixerStrip({
  id,
  label,
  icon,
  fx,
  flag,
  onChange,
  onRemove,
  children
}: {
  /** The mixer channel or media source whose level the meter shows. */
  id: string
  label: string
  icon: ReactNode
  fx: AudioFx
  /** Why the strip is silent, when it is. */
  flag?: { text: string; detail?: string }
  onChange: (patch: Partial<AudioFx>) => void
  onRemove?: () => void
  /** Settings beyond the ones every strip has. */
  children?: ReactNode
}) {
  const meterRef = useRef<HTMLSpanElement>(null)
  const [open, setOpen] = useState(false)

  useEffect(() => {
    let frame = 0
    let shown = 0
    const tick = (): void => {
      // Square root spreads quiet speech across the bar instead of leaving it
      // huddled at the left; the fall-off keeps peaks readable.
      const level = Math.sqrt(compositor.level(id))
      shown = Math.max(level, shown - 0.03)
      if (meterRef.current) meterRef.current.style.width = `${Math.round(shown * 100)}%`
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [id])

  return (
    <div className="mixer-strip">
      <div className="mixer-strip-head">
        <span className="studio-row-icon">{icon}</span>
        <span className="mixer-label" title={label}>
          {label}
        </span>
        {flag && (
          <span className="studio-flag" title={flag.detail}>
            {flag.text}
          </span>
        )}
        {fx.monitor !== 'off' && (
          <span className="studio-flag quiet" title="You hear this channel yourself">
            {fx.monitor === 'monitor' ? 'monitor only' : 'monitored'}
          </span>
        )}
        <div className="spacer" />
        <button
          className={`btn icon sm ghost ${fx.muted ? 'muted' : ''}`}
          onClick={() => onChange({ muted: !fx.muted })}
          title={fx.muted ? 'Unmute' : 'Mute'}
        >
          {fx.muted ? <MutedIcon /> : <SpeakerIcon />}
        </button>
        <button
          className={`btn icon sm ghost ${open ? 'on' : ''}`}
          onClick={() => setOpen((o) => !o)}
          title="Channel settings"
        >
          <SlidersIcon size={13} />
        </button>
        {onRemove && (
          <button className="btn icon sm ghost" onClick={onRemove} title="Take off the mixer">
            <CloseIcon size={13} />
          </button>
        )}
      </div>
      <div className="mixer-meter">
        <span ref={meterRef} style={{ width: 0 }} />
      </div>
      <input
        type="range"
        min={0}
        max={1}
        step={0.01}
        value={fx.volume}
        onChange={(e) => onChange({ volume: Number(e.target.value) })}
        title={`${Math.round(fx.volume * 100)}%`}
      />
      {open && (
        <div className="mixer-settings">
          {children}
          <FxSettings fx={fx} onChange={onChange} />
        </div>
      )}
    </div>
  )
}

/** The settings only a device channel has: which device, and what cleans it up. */
function ChannelSettings({
  channel,
  devices,
  onChange
}: {
  channel: AudioChannel
  devices: AudioDevice[]
  onChange: (patch: Partial<AudioChannel>) => void
}) {
  const input = channel.kind === 'input'
  const known = !channel.deviceId || devices.some((d) => d.id === channel.deviceId)
  return (
    <>
      <Setting label="Name">
        <input
          className="input sm"
          value={channel.name}
          onChange={(e) => onChange({ name: e.target.value })}
        />
      </Setting>
      <Setting label="Device">
        <select
          className="input sm"
          value={channel.deviceId}
          onChange={(e) => {
            const picked = devices.find((d) => d.id === e.target.value)
            onChange({ deviceId: picked?.id ?? '', deviceName: picked?.name ?? '' })
          }}
        >
          <option value="">{input ? 'Default microphone' : 'Default output'}</option>
          {!known && (
            <option value={channel.deviceId}>{channel.deviceName || 'Saved device'} (not connected)</option>
          )}
          {devices.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </select>
      </Setting>
      <Setting label={`Boost - ${channel.boostDb} dB`}>
        <input
          type="range"
          min={0}
          max={MAX_BOOST_DB}
          step={1}
          value={channel.boostDb}
          onChange={(e) => onChange({ boostDb: Number(e.target.value) })}
        />
      </Setting>
      {input && (
        <Tick
          label="Noise suppression"
          on={channel.noiseSuppression}
          onClick={() => onChange({ noiseSuppression: !channel.noiseSuppression })}
        />
      )}
      <Tick label="Noise gate" on={channel.gate} onClick={() => onChange({ gate: !channel.gate })} />
      {channel.gate && (
        <Setting label={`Gate opens above ${channel.gateThreshold} dB`}>
          <input
            type="range"
            min={-80}
            max={0}
            step={1}
            value={channel.gateThreshold}
            onChange={(e) => onChange({ gateThreshold: Number(e.target.value) })}
          />
        </Setting>
      )}
      <Tick
        label="Compressor"
        on={channel.compressor}
        onClick={() => onChange({ compressor: !channel.compressor })}
      />
      {channel.compressor && (
        <>
          <Setting label={`Compress above ${channel.compressorThreshold} dB`}>
            <input
              type="range"
              min={-60}
              max={0}
              step={1}
              value={channel.compressorThreshold}
              onChange={(e) => onChange({ compressorThreshold: Number(e.target.value) })}
            />
          </Setting>
          <Setting label={`Ratio - ${channel.compressorRatio}:1`}>
            <input
              type="range"
              min={1}
              max={20}
              step={0.5}
              value={channel.compressorRatio}
              onChange={(e) => onChange({ compressorRatio: Number(e.target.value) })}
            />
          </Setting>
        </>
      )}
    </>
  )
}

/** The name of a row, being typed over. Enter or clicking away keeps it; Escape does not. */
function RenameInput({
  initial,
  onCommit,
  onCancel
}: {
  initial: string
  onCommit: (name: string) => void
  onCancel: () => void
}) {
  const [value, setValue] = useState(initial)
  // Escape unmounts the input, which blurs it; that blur must not then commit.
  const cancelled = useRef(false)
  return (
    <input
      className="input sm"
      autoFocus
      value={value}
      onFocus={(e) => e.target.select()}
      onChange={(e) => setValue(e.target.value)}
      onBlur={() => {
        if (!cancelled.current) onCommit(value)
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key === 'Escape') {
          cancelled.current = true
          onCancel()
        }
      }}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    />
  )
}

/**
 * Scenes, the sources of the selected scene, and the audio mixer - the three
 * docks along the bottom of a streaming app, side by side in one panel - under
 * the switch between arranging on air and arranging in private.
 */
export default function StudioPanel({
  studio,
  selectedId,
  selectedIds,
  onSelect,
  onSelectAll,
  onChange,
  onAdd,
  onEdit,
  onTool,
  renamingSource,
  onRenameSource,
  history,
  onEnable,
  onPack,
  onImport
}: Props) {
  useSyncExternalStore(compositor.subscribe, compositor.getVersion)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [renameValue, setRenameValue] = useState('')
  const [picking, setPicking] = useState(false)
  /** Asked before studio mode is left with edits that were never pushed. */
  const [leaving, setLeaving] = useState(false)
  const [inputs, setInputs] = useState<AudioDevice[]>([])
  const [outputs, setOutputs] = useState<AudioDevice[] | null>(null)
  const [dragging, setDragging] = useState<string | null>(null)
  const [drop, setDrop] = useState<{ id: string; place: DropPlace } | null>(null)
  const [menu, setMenu] = useState<MenuState | null>(null)
  const [renamingCollection, setRenamingCollection] = useState(false)

  const channels = studio.audio.channels
  const enabled = studio.enabled

  useEffect(() => {
    if (!enabled) return
    const load = (): void => {
      void navigator.mediaDevices
        .enumerateDevices()
        .then((all) =>
          setInputs(
            all
              .filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default')
              .filter((d) => d.deviceId !== 'communications')
              .map((d, i) => ({ id: d.deviceId, name: d.label || `Microphone ${i + 1}` }))
          )
        )
        .catch(() => setInputs([]))
      void window.hydracast
        .listOutputDevices()
        .then(setOutputs)
        .catch(() => setOutputs([]))
    }
    load()
    navigator.mediaDevices.addEventListener('devicechange', load)
    return () => navigator.mediaDevices.removeEventListener('devicechange', load)
    // Device names are withheld until one has been opened, so the lists are
    // read again when the picker opens and when a channel is switched on.
  }, [enabled, picking, channels.length])

  const dirty = useMemo(() => isDraftDirty(studio), [studio.draft, studio.scenes, studio.activeSceneId])

  if (!enabled) {
    return (
      <div className="studio-off">
        <div>
          <div style={{ fontWeight: 700, fontSize: 13 }}>The built-in studio is off</div>
          <div className="hint" style={{ marginTop: 3 }}>
            Hydracast is waiting for Streamlabs or OBS to publish. Turn the studio on to build
            scenes from your screens, windows and webcam here and stream without either.
          </div>
        </div>
        <button className="btn primary" onClick={onEnable}>
          Use the built-in studio
        </button>
      </div>
    )
  }

  // Everything below edits the studio as the editor sees it - the draft in
  // studio mode - and `edit` folds the result back into the real one.
  const view = editedStudio(studio)
  const edit = (next: StudioConfig): void => onChange(commitEdit(studio, next))
  const studioMode = studio.draft !== null

  const scene = activeScene(view)
  const selected = scene.sources.find((s) => s.id === selectedId) ?? null
  // Listed front-most first, the way layers are everywhere else.
  const rows = [...scene.sources].reverse()
  const folders = new Map(rows.filter((s) => s.kind === 'folder').map((f) => [f.id, f]))
  const listed = rows.filter((s) => !s.groupId || !folders.get(s.groupId)?.collapsed)
  const canMove = (delta: -1 | 1): boolean =>
    !!selected && activeScene(reorderSource(view, scene.id, selected.id, delta)) !== scene

  const patch = (source: SceneSource, change: Partial<SceneSource>): void =>
    edit(patchSource(view, scene.id, source.id, change))

  const commitRename = (): void => {
    if (renaming && renameValue.trim()) edit(renameScene(view, renaming, renameValue))
    setRenaming(null)
  }

  const actions: SourceActions = {
    view,
    edit,
    selection: selectedIds,
    select: onSelect,
    selectAll: onSelectAll,
    drafting: studioMode,
    open: onTool,
    rename: (id) => onRenameSource(id),
    add: onAdd,
    history
  }

  const renameSource = (source: SceneSource, name: string): void => {
    const next = name.trim().slice(0, 80)
    if (next && next !== source.name) patch(source, { name: next })
    onRenameSource(null)
  }

  /** A click on a row: alone it selects, with Ctrl it toggles, with Shift it extends. */
  const clickRow = (e: { ctrlKey: boolean; shiftKey: boolean }, id: string): void => {
    if (e.shiftKey && selectedId && selectedId !== id) {
      const ids = listed.map((s) => s.id)
      const [from, to] = [ids.indexOf(selectedId), ids.indexOf(id)].sort((a, b) => a - b)
      if (from >= 0) {
        // The row clicked ends up last, so it is the one further clicks extend from.
        const range = ids.slice(from, to + 1).filter((x) => x !== id)
        onSelectAll([...new Set([...selectedIds, ...range, id])])
        return
      }
    }
    onSelect(id, e.ctrlKey)
  }

  // Collections hold what is on air too, so they act on the studio itself
  // rather than on the draft.
  const collections = collectionList(studio)
  const collectionMenu = (): MenuState['items'] => [
    {
      label: 'New collection',
      onClick: () => {
        onChange(addCollection(studio, 'New collection', () => crypto.randomUUID()), true)
        onSelect(null)
        setRenamingCollection(true)
      }
    },
    {
      label: 'Duplicate this collection',
      onClick: () => {
        onChange(addCollection(studio, `${studio.collection.name} copy`, () => crypto.randomUUID(), true), true)
        onSelect(null)
      }
    },
    { label: 'Rename', onClick: () => setRenamingCollection(true) },
    'separator',
    { label: 'Import from Streamlabs...', onClick: onImport },
    { label: 'Install a pack...', onClick: () => onPack('import') },
    'separator',
    {
      label: 'Remove this collection',
      danger: true,
      disabled: collections.length <= 1,
      onClick: () => {
        onChange(removeCollection(studio), true)
        onSelect(null)
      }
    }
  ]

  const switchScene = (id: string): void => {
    if (id === scene.id) return
    edit({ ...view, activeSceneId: id })
    onSelect(null)
  }

  const sceneMenu = (id: string): MenuState['items'] => {
    const at = view.scenes.findIndex((s) => s.id === id)
    const target = view.scenes[at]
    return [
      {
        label: 'Rename',
        onClick: () => {
          setRenaming(id)
          setRenameValue(target.name)
        }
      },
      {
        label: 'Duplicate',
        onClick: () => {
          edit(duplicateScene(view, id, () => crypto.randomUUID()))
          onSelect(null)
        }
      },
      'separator',
      { label: 'Move up', disabled: at === 0, onClick: () => edit(moveScene(view, id, -1)) },
      {
        label: 'Move down',
        disabled: at === view.scenes.length - 1,
        onClick: () => edit(moveScene(view, id, 1))
      },
      'separator',
      { label: 'Export as a pack...', onClick: () => onPack('export') },
      {
        label: 'Remove',
        danger: true,
        disabled: view.scenes.length <= 1,
        onClick: () => {
          edit(removeScene(view, id))
          onSelect(null)
        }
      }
    ]
  }

  /* ---------------- studio mode ---------------- */

  const enterStudioMode = (): void => {
    if (!studioMode) onChange(resetDraft(studio), true)
  }
  const leave = (push: boolean): void => {
    onChange(leaveStudioMode(push ? pushDraft(studio) : studio), true)
    setLeaving(false)
    onSelect(null)
  }

  // The transition is how scenes change on air, so it is not part of the draft.
  const transition = studio.transition
  const setTransition = (change: Partial<SceneTransition>): void =>
    onChange(keepStinger({ ...studio, transition: { ...transition, ...change } }))
  /** The remembered stinger in use, if the transition is one. */
  const stinger = transition.kind === 'stinger' ? studio.stingers.find((s) => s.path === transition.path) : undefined
  const addStingerVideo = async (): Promise<void> => {
    const [picked] = await window.hydracast.pickFiles('media', false)
    if (picked) setTransition({ kind: 'stinger', path: picked })
  }

  /* ---------------- drag and drop ---------------- */

  const placeOver = (e: ReactDragEvent, target: SceneSource): DropPlace => {
    const rect = e.currentTarget.getBoundingClientRect()
    const along = (e.clientY - rect.top) / Math.max(1, rect.height)
    const moving = scene.sources.find((s) => s.id === dragging)
    if (target.kind === 'folder' && moving?.kind !== 'folder') return along < 0.3 ? 'above' : 'into'
    return along < 0.5 ? 'above' : 'below'
  }

  const endDrag = (): void => {
    setDragging(null)
    setDrop(null)
  }

  /* ---------------- mixer ---------------- */

  const setChannels = (next: AudioChannel[]): void =>
    onChange({ ...studio, audio: { ...studio.audio, channels: next } })

  const patchChannel = (id: string, change: Partial<AudioChannel>): void =>
    setChannels(channels.map((c) => (c.id === id ? { ...c, ...change, id: c.id, kind: c.kind } : c)))

  const toggleDevice = (kind: AudioChannel['kind'], device: AudioDevice): void => {
    const active = channels.filter((c) => c.kind === kind && c.deviceId === device.id)
    setChannels(
      active.length
        ? channels.filter((c) => !active.includes(c))
        : [...channels, newAudioChannel(crypto.randomUUID(), kind, device)]
    )
  }

  const deviceRow = (kind: AudioChannel['kind'], device: AudioDevice, label: string): JSX.Element => {
    const on = channels.some((c) => c.kind === kind && c.deviceId === device.id)
    return (
      <button
        key={`${kind}:${device.id}`}
        className={`mixer-device ${on ? 'on' : ''}`}
        onClick={() => toggleDevice(kind, device)}
        title={on ? `Take ${label} off the mixer` : `Put ${label} on the mixer`}
      >
        <span className={`studio-check ${on ? 'on' : ''}`} />
        <span className="studio-row-name">{label}</span>
      </button>
    )
  }

  const media = compositor.mediaOnAir()

  return (
    <div className="studio-body">
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
      {/* ---------------- live / studio ---------------- */}
      <div className={`studio-mode ${studioMode ? 'drafting' : ''}`}>
        <div className="seg">
          <button
            className={studioMode ? '' : 'active'}
            title="Every change goes on air as you make it"
            onClick={() => {
              if (!studioMode) return
              if (dirty) setLeaving(true)
              else leave(false)
            }}
          >
            Live
          </button>
          <button
            className={studioMode ? 'active' : ''}
            title="Arrange scenes and sources off air, then push them live"
            onClick={enterStudioMode}
          >
            Studio
          </button>
        </div>
        {leaving ? (
          <>
            <span className="studio-mode-note">Studio mode has changes that are not on air.</span>
            <div className="spacer" />
            <button className="btn sm ghost" onClick={() => setLeaving(false)}>
              Stay
            </button>
            <button className="btn sm ghost" onClick={() => leave(false)}>
              Drop them
            </button>
            <button className="btn sm primary" onClick={() => leave(true)}>
              Push and leave
            </button>
          </>
        ) : studioMode ? (
          <>
            <span className="studio-mode-note">
              {dirty
                ? 'Not on air yet - the audience still sees the live feed.'
                : 'Matches what is on air. Changes stay here until pushed.'}
            </span>
            <div className="spacer" />
            <button
              className="btn sm ghost"
              disabled={!dirty}
              title="Throw the changes away and start again from what is on air"
              onClick={() => {
                onChange(resetDraft(studio), true)
                onSelect(null)
              }}
            >
              Discard
            </button>
            <button
              className="btn sm primary"
              disabled={!dirty}
              title="Put these scenes on air"
              onClick={() => onChange(pushDraft(studio), true)}
            >
              Push to live
            </button>
          </>
        ) : (
          <span className="studio-mode-note">Every change is on air the moment you make it.</span>
        )}
        <div className="studio-transition" title="How one scene gives way to the next on air">
          <label>
            <span>Transition</span>
            <select
              className="input sm"
              value={transition.kind !== 'stinger' ? transition.kind : stinger ? `stinger:${stinger.path}` : 'stinger'}
              onChange={(e) => {
                const value = e.target.value
                if (value === 'stinger') void addStingerVideo()
                else if (value.startsWith('stinger:')) onChange(pickStinger(studio, value.slice(8)))
                else setTransition({ kind: value as SceneTransition['kind'] })
              }}
            >
              {TRANSITIONS.filter((t) => t.value !== 'stinger').map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
              {studio.stingers.length > 0 && (
                <optgroup label="Saved stingers">
                  {studio.stingers.map((s) => (
                    <option key={s.path} value={`stinger:${s.path}`}>
                      {s.name}
                    </option>
                  ))}
                </optgroup>
              )}
              <option value="stinger">Add a stinger video...</option>
            </select>
          </label>
          {transition.kind === 'stinger' ? (
            <>
              {stinger ? (
                <input
                  className="input sm studio-stinger-name"
                  value={stinger.name}
                  title={`The name this stinger is saved under - ${stinger.path}`}
                  onChange={(e) => onChange(renameStinger(studio, stinger.path, e.target.value))}
                />
              ) : (
                <button
                  className="btn sm ghost studio-foot-file"
                  title="Choose the stinger video - WebM keeps its transparency"
                  onClick={() => void addStingerVideo()}
                >
                  Choose video...
                </button>
              )}
              <button
                className="btn sm ghost"
                title="Take this stinger off the saved list - scenes change with a cut. To keep it and use something else, just pick another transition."
                onClick={() => onChange(forgetStinger({ ...studio, transition: { ...transition, kind: 'cut' } }, transition.path))}
              >
                Forget
              </button>
              <label title="How far into the video the scene underneath changes">
                <span>Cut at, ms</span>
                <input
                  className="input sm mono"
                  type="number"
                  min={0}
                  max={60000}
                  step={50}
                  value={transition.cutMs}
                  onChange={(e) => setTransition({ cutMs: Math.max(0, Number(e.target.value) || 0) })}
                />
              </label>
              <label title="How loud the stinger's own sound is">
                <span>Volume, %</span>
                <input
                  className="input sm mono"
                  type="number"
                  min={0}
                  max={100}
                  step={5}
                  value={Math.round(transition.volume * 100)}
                  onChange={(e) => setTransition({ volume: Math.min(1, Math.max(0, (Number(e.target.value) || 0) / 100)) })}
                />
              </label>
              <label title="Where the stinger's sound goes. If your Desktop audio channel records your speakers, use Monitor only: monitoring on top of that would put the sound on stream twice.">
                <span>Sound</span>
                <select
                  className="input sm"
                  value={transition.monitor}
                  onChange={(e) => setTransition({ monitor: e.target.value as AudioMonitor })}
                >
                  {MONITOR_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </label>
            </>
          ) : (
            transition.kind !== 'cut' && (
              <label>
                <span>Length, ms</span>
                <input
                  className="input sm mono"
                  type="number"
                  min={50}
                  max={MAX_TRANSITION_MS}
                  step={50}
                  value={transition.durationMs}
                  onChange={(e) =>
                    setTransition({
                      durationMs: Math.min(MAX_TRANSITION_MS, Math.max(50, Number(e.target.value) || 50))
                    })
                  }
                />
              </label>
            )
          )}
        </div>
      </div>

      <div className="studio-docks">
        {/* ---------------- scenes ---------------- */}
        <div className="studio-dock">
          <div className="studio-dock-head">
            <span>Scenes</span>
            <div className="spacer" />
            <button
              className="btn icon sm ghost"
              title="Install a pack - scenes someone else made"
              onClick={() => onPack('import')}
            >
              <ImportIcon size={13} />
            </button>
            <button
              className="btn icon sm ghost"
              title="Export scenes as a pack to share"
              onClick={() => onPack('export')}
            >
              <ExportIcon size={13} />
            </button>
            <button
              className="btn icon sm ghost"
              title="Add a scene"
              onClick={() => {
                const id = crypto.randomUUID()
                edit(addScene(view, id, `Scene ${view.scenes.length + 1}`))
                onSelect(null)
              }}
            >
              <PlusIcon size={14} />
            </button>
            <button
              className="btn icon sm ghost"
              title={
                view.scenes.length > 1 ? `Remove ${scene.name}` : 'The last scene cannot be removed'
              }
              disabled={view.scenes.length <= 1}
              onClick={() => {
                edit(removeScene(view, scene.id))
                onSelect(null)
              }}
            >
              <TrashIcon size={13} />
            </button>
          </div>
          <div className="studio-collection" title="Scene collections: a set of scenes for each kind of stream">
            {renamingCollection ? (
              <RenameInput
                initial={studio.collection.name}
                onCommit={(name) => {
                  if (name.trim()) onChange(renameCollection(studio, name.trim().slice(0, 60)), true)
                  setRenamingCollection(false)
                }}
                onCancel={() => setRenamingCollection(false)}
              />
            ) : (
              <select
                className="input sm"
                value={studio.collection.id}
                title="Switch collection - right-click for more"
                onChange={(e) => {
                  onChange(switchCollection(studio, e.target.value), true)
                  onSelect(null)
                }}
                onContextMenu={(e) => {
                  e.preventDefault()
                  setMenu({ x: e.clientX, y: e.clientY, items: collectionMenu() })
                }}
                onKeyDown={(e) => {
                  if (e.key === 'F2') setRenamingCollection(true)
                }}
              >
                {collections.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            )}
            {!renamingCollection && (
              <button
                className="btn icon sm ghost"
                title="Rename this collection"
                onClick={() => setRenamingCollection(true)}
              >
                <PenIcon size={13} />
              </button>
            )}
            <button
              className="btn icon sm ghost"
              title="New, duplicate, rename or remove a scene collection"
              onClick={(e) => {
                const at = e.currentTarget.getBoundingClientRect()
                setMenu({ x: at.left, y: at.bottom + 4, items: collectionMenu() })
              }}
            >
              <LayersIcon size={13} />
            </button>
          </div>
          <div className="studio-list">
            {view.scenes.map((s) => (
              <div
                key={s.id}
                className={`studio-row ${s.id === scene.id ? 'active' : ''}`}
                onClick={() => switchScene(s.id)}
                onContextMenu={(e) => {
                  e.preventDefault()
                  setMenu({ x: e.clientX, y: e.clientY, items: sceneMenu(s.id) })
                }}
                onDoubleClick={() => {
                  setRenaming(s.id)
                  setRenameValue(s.name)
                }}
                title="Click to switch - double-click to rename - right-click for more"
              >
                {renaming === s.id ? (
                  <input
                    className="input sm"
                    autoFocus
                    value={renameValue}
                    onChange={(e) => setRenameValue(e.target.value)}
                    onBlur={commitRename}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commitRename()
                      if (e.key === 'Escape') setRenaming(null)
                    }}
                    onClick={(e) => e.stopPropagation()}
                  />
                ) : (
                  <span className="studio-row-name">{s.name}</span>
                )}
                {studioMode && s.id === studio.activeSceneId && (
                  <span className="studio-flag live" title="This scene is on air">
                    live
                  </span>
                )}
              </div>
            ))}
          </div>
        </div>

        {/* ---------------- sources ---------------- */}
        <div className="studio-dock wide">
          <div className="studio-dock-head">
            <span>Sources</span>
            <div className="spacer" />
            <button className="btn icon sm ghost" title="Add a source" onClick={onAdd}>
              <PlusIcon size={14} />
            </button>
            <button
              className="btn icon sm ghost"
              title={
                selected && selected.kind !== 'folder'
                  ? `New folder holding ${selected.name}`
                  : 'New folder'
              }
              onClick={() => groupIntoFolder(actions, selected)}
            >
              <FolderIcon size={13} />
            </button>
            <button
              className="btn icon sm ghost"
              title="Bring forward"
              disabled={!canMove(1)}
              onClick={() => selected && edit(reorderSource(view, scene.id, selected.id, 1))}
            >
              <ArrowUpIcon size={13} />
            </button>
            <button
              className="btn icon sm ghost"
              title="Send backward"
              disabled={!canMove(-1)}
              onClick={() => selected && edit(reorderSource(view, scene.id, selected.id, -1))}
            >
              <ArrowDownIcon size={13} />
            </button>
            <button
              className="btn icon sm ghost"
              title="Fit to the canvas"
              disabled={!selected || !isVisual(selected.kind)}
              onClick={() => selected && transform(actions, selected, 'fit')}
            >
              <FitIcon size={13} />
            </button>
            <button
              className="btn icon sm ghost"
              title="Properties"
              disabled={!selected}
              onClick={() => selected && onEdit(selected.id)}
            >
              <PenIcon size={13} />
            </button>
            <button
              className="btn icon sm ghost"
              title={
                selected?.kind === 'folder'
                  ? 'Remove this folder - its sources stay in the scene'
                  : 'Remove this source'
              }
              disabled={!selected}
              onClick={() => selected && remove(actions, selected)}
            >
              <TrashIcon size={13} />
            </button>
          </div>
          <div
            className="studio-list"
            onDragOver={(e) => {
              if (!dragging) return
              e.preventDefault()
              // Past the last row: the very back of the scene.
              if (e.target === e.currentTarget) setDrop(null)
            }}
            onContextMenu={(e) => {
              // On a row, the row's own menu has already opened.
              if (e.target !== e.currentTarget) return
              e.preventDefault()
              setMenu({ x: e.clientX, y: e.clientY, items: sourceMenu(actions, null) })
            }}
            onDrop={(e) => {
              e.preventDefault()
              if (dragging && e.target === e.currentTarget) {
                edit(moveSource(view, scene.id, dragging, null, null))
              }
              endDrag()
            }}
          >
            {listed.map((s) => {
              const folder = s.groupId ? folders.get(s.groupId) : undefined
              const isFolder = s.kind === 'folder'
              const info = compositor.infoFor(s)
              const shown = s.visible && (folder?.visible ?? true)
              const over = drop?.id === s.id && dragging !== s.id ? `drop-${drop.place}` : ''
              return (
                <div
                  key={s.id}
                  draggable={renamingSource !== s.id}
                  tabIndex={-1}
                  className={`studio-row ${selectedIds.includes(s.id) ? 'active' : ''} ${
                    shown ? '' : 'hidden-source'
                  } ${folder ? 'nested' : ''} ${dragging === s.id ? 'dragging' : ''} ${over}`}
                  title="Drag to change what is in front - right-click for more"
                  onClick={(e) => clickRow(e, s.id)}
                  onDoubleClick={() => (isFolder ? onRenameSource(s.id) : onEdit(s.id))}
                  onKeyDown={(e) => {
                    if (e.key === 'F2') onRenameSource(s.id)
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault()
                    e.stopPropagation()
                    // One of several selected keeps them all; anything else is selected alone.
                    const kept = selectedIds.length > 1 && selectedIds.includes(s.id)
                    if (!kept) onSelect(s.id)
                    setMenu({
                      x: e.clientX,
                      y: e.clientY,
                      items: sourceMenu(kept ? actions : { ...actions, selection: [s.id] }, s)
                    })
                  }}
                  onDragStart={(e) => {
                    e.dataTransfer.effectAllowed = 'move'
                    e.dataTransfer.setData('text/plain', s.id)
                    setDragging(s.id)
                  }}
                  onDragOver={(e) => {
                    if (!dragging) return
                    e.preventDefault()
                    e.dataTransfer.dropEffect = 'move'
                    const place = placeOver(e, s)
                    if (drop?.id !== s.id || drop.place !== place) setDrop({ id: s.id, place })
                  }}
                  onDrop={(e) => {
                    e.preventDefault()
                    e.stopPropagation()
                    if (dragging && dragging !== s.id) {
                      edit(dropSource(view, scene.id, dragging, s.id, placeOver(e, s)))
                    }
                    endDrag()
                  }}
                  onDragEnd={endDrag}
                >
                  {isFolder && (
                    <button
                      className={`btn icon sm ghost studio-fold ${s.collapsed ? 'closed' : ''}`}
                      title={s.collapsed ? 'Show what is in this folder' : 'Fold away'}
                      onClick={(e) => {
                        e.stopPropagation()
                        patch(s, { collapsed: !s.collapsed })
                      }}
                    >
                      <ChevronIcon size={13} />
                    </button>
                  )}
                  <span className="studio-row-icon">
                    <SourceKindIcon kind={s.kind} />
                  </span>
                  {renamingSource === s.id ? (
                    <RenameInput
                      initial={s.name}
                      onCommit={(name) => renameSource(s, name)}
                      onCancel={() => onRenameSource(null)}
                    />
                  ) : (
                    <span className="studio-row-name">{s.name}</span>
                  )}
                  {!isFolder && (s.filters?.some((f) => f.enabled) ?? false) && (
                    <span
                      className="studio-flag quiet"
                      title="This source has filters - click to edit them"
                      onClick={(e) => {
                        e.stopPropagation()
                        onTool('filters', s.id)
                      }}
                    >
                      fx
                    </span>
                  )}
                  {isFolder && (
                    <span className="studio-count">
                      {rows.filter((r) => r.groupId === s.id).length}
                    </span>
                  )}
                  {!isFolder && info.status !== 'ok' && info.status !== 'loading' && (
                    <span className="studio-flag" title={info.detail}>
                      {info.status === 'missing' ? 'not found' : 'error'}
                    </span>
                  )}
                  <button
                    className="btn icon sm ghost"
                    title={
                      s.locked
                        ? 'Unlock'
                        : isFolder
                          ? 'Lock everything in this folder'
                          : 'Lock in place'
                    }
                    onClick={(e) => {
                      e.stopPropagation()
                      patch(s, { locked: !s.locked })
                    }}
                  >
                    {s.locked ? <LockIcon size={13} /> : <UnlockIcon size={13} />}
                  </button>
                  <button
                    className="btn icon sm ghost"
                    title={
                      isFolder
                        ? s.visible
                          ? 'Hide everything in this folder'
                          : 'Show this folder'
                        : s.visible
                          ? 'Hide'
                          : 'Show'
                    }
                    onClick={(e) => {
                      e.stopPropagation()
                      patch(s, { visible: !s.visible })
                    }}
                  >
                    {s.visible ? <EyeIcon size={13} /> : <EyeOffIcon size={13} />}
                  </button>
                </div>
              )
            })}
            {rows.length === 0 && (
              <button className="studio-empty" onClick={onAdd}>
                <PlusIcon size={14} />
                Add a source to {scene.name}
              </button>
            )}
          </div>
        </div>

        {/* ---------------- mixer ---------------- */}
        <div className="studio-dock">
          <div className="studio-dock-head">
            <span>Audio mixer</span>
            <div className="spacer" />
            <button
              className={`btn icon sm ghost ${picking ? 'on' : ''}`}
              title="Choose which outputs and inputs are on the mixer"
              onClick={() => setPicking((p) => !p)}
            >
              {picking ? <CloseIcon size={13} /> : <PlusIcon size={14} />}
            </button>
          </div>
          <div className="studio-list mixer">
            {picking && (
              <div className="mixer-picker">
                <div className="mixer-picker-title">
                  <SpeakerIcon size={12} />
                  Outputs - what the PC plays
                </div>
                {deviceRow('output', { id: '', name: '' }, 'Default output')}
                {outputs === null && <div className="hint">Looking for output devices...</div>}
                {(outputs ?? []).map((d) => deviceRow('output', d, d.name))}
                <div className="mixer-picker-title">
                  <MicIcon size={12} />
                  Inputs - microphones and line in
                </div>
                {deviceRow('input', { id: '', name: '' }, 'Default microphone')}
                {inputs.map((d) => deviceRow('input', d, d.name))}
                <div className="hint">
                  Ticked devices are on the mixer and in the stream. The default output is also one
                  of the devices listed under it - tick both and it is heard twice.
                </div>
              </div>
            )}

            {channels.map((channel) => {
              const info = compositor.channelInfo(channel.id)
              return (
                <MixerStrip
                  key={channel.id}
                  id={channel.id}
                  label={channel.name}
                  icon={channel.kind === 'input' ? <MicIcon size={13} /> : <SpeakerIcon size={13} />}
                  fx={channel}
                  flag={
                    info.status === 'error' || info.status === 'missing'
                      ? { text: 'unavailable', detail: info.detail }
                      : undefined
                  }
                  onChange={(change) => patchChannel(channel.id, change)}
                  onRemove={() => setChannels(channels.filter((c) => c.id !== channel.id))}
                >
                  <ChannelSettings
                    channel={channel}
                    devices={channel.kind === 'input' ? inputs : (outputs ?? [])}
                    onChange={(change) => patchChannel(channel.id, change)}
                  />
                </MixerStrip>
              )
            })}

            {media.map((source) => (
              <MixerStrip
                key={source.id}
                id={source.id}
                label={source.name}
                icon={<FilmIcon size={13} />}
                fx={{
                  volume: source.volume ?? 1,
                  muted: !!source.muted,
                  mono: !!source.mono,
                  balance: source.balance ?? 0,
                  delayMs: source.delayMs ?? 0,
                  monitor: source.monitor ?? 'off'
                }}
                // On air and in the draft alike: a fader moved on a live
                // source must not be undone by the next push.
                onChange={(change) => onChange(patchSourceEverywhere(studio, source.id, change))}
              />
            ))}

            {channels.length === 0 && media.length === 0 && !picking && (
              <button className="studio-empty" onClick={() => setPicking(true)}>
                <PlusIcon size={14} />
                Choose outputs and inputs
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
