import { Fragment, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import type {
  ActivityEvent,
  AppConfig,
  AppSettings,
  ArrangedColumn,
  OAuthClientConfig,
  ArrangedGroup,
  ChatMessage,
  LayoutValues,
  LogEntry,
  PanelId,
  PanelRegion,
  PanelState,
  PreviewQuality,
  PlatformKind,
  Snapshot
} from '@shared/types'
import {
  activeLayout,
  arrangePanels,
  COLUMNS_FLEX,
  DEFAULT_LAYOUT_ID,
  isLayoutDirty,
  layoutLabel,
  layoutValuesOf,
  maxSpan,
  placePanel,
  panelsIn,
  PANEL_REGIONS,
  PANEL_TITLES,
  totalViewers,
  uniqueLayoutName,
  withPanel
} from '@shared/types'
import type { Scene, SceneSource, StudioConfig } from '@shared/studio'
import type { GameSuggestion } from '@shared/gamematch'
import {
  activeScene,
  addCollectionWith,
  addSource,
  channelLevel,
  commitEdit,
  copyScenes,
  editedStudio,
  containRect,
  hugsContent,
  hugsItsContent,
  leaveStudioMode,
  patchChannel,
  patchSource,
  pushDraft,
  resetDraft
} from '@shared/studio'
import { compositor } from './studio/compositor'
import {
  AlertIcon,
  GamepadIcon,
  UserIcon,
  BellIcon,
  PenIcon,
  BroadcastIcon,
  ChatIcon,
  CheckIcon,
  CloseIcon,
  CopyIcon,
  EyeIcon,
  LogsIcon,
  MaximizeIcon,
  MinimizeIcon,
  PlayIcon,
  RestoreIcon,
  SettingsIcon,
  StopIcon
} from './icons'
import PreviewPane from './components/PreviewPane'
import PlatformCard from './components/PlatformCard'
import ActivityPane from './components/ActivityPane'
import LayoutMenu from './components/LayoutMenu'
import PanelFrame from './components/PanelFrame'
import PanelMenu from './components/PanelMenu'
import ChatPane from './components/ChatPane'
import ConnectModal from './components/ConnectModal'
import ReconnectBanner from './components/ReconnectBanner'
import SettingsModal from './components/SettingsModal'
import SourceModal from './components/SourceModal'
import PackModal from './components/PackModal'
import TransformModal from './components/TransformModal'
import FiltersModal from './components/FiltersModal'
import AlertModal from './components/AlertModal'
import InteractModal from './components/InteractModal'
import ImportModal from './components/ImportModal'
import { resolveImportFit } from '@shared/slobs'
import OutputControls from './components/OutputControls'
import { refreshDisplays } from './studio/projector'
import type { EditHistory, SourceTool } from './studio/sourceMenu'
import { IDLE_RECORDING } from '@shared/recording'
import AccountModal from './components/AccountModal'
import type { AccountState } from '@shared/site'
import { installPack } from '@shared/pack'
import type { UpdateState } from '@shared/update'
import { DEFAULT_SITE_URL } from '@shared/site'
import type { OpenedPack } from './components/PackModal'
import StudioPanel from './components/StudioPanel'
import StudioPreview from './components/StudioPreview'

type View = 'broadcast' | 'logs'

/** Bounds for the draggable side columns, px. */
const MIN_CHAT_W = 280
const MAX_CHAT_W = 820

/**
 * Bounds for the middle column.
 *
 * Narrower at the bottom end than the chat column because the middle is where
 * the destinations list tends to go, and that reads fine in less width than a
 * chat log does.
 */
const MIN_CENTER_W = 220
const MAX_CENTER_W = 900

/** Which boundary a drag is moving. The left column absorbs the difference. */
type ResizeEdge = 'center' | 'right'

/** What a splitter and the gaps either side of it add between two columns, px. */
const SPLITTER_SPACE = 5 + 16 * 2
/** The least height a panel can be dragged down to, px. */
const MIN_PANEL_H = 64

const isGroup = (cell: ArrangedColumn | ArrangedGroup): cell is ArrangedGroup => 'cells' in cell
const regionsOf = (cell: ArrangedColumn | ArrangedGroup): PanelRegion[] =>
  isGroup(cell) ? cell.regions : [cell.region]

const emptySnapshot: Snapshot = {
  ingest: {
    listening: false,
    publishing: false,
    bitrateKbps: 0,
    width: 0,
    height: 0,
    fps: 0,
    videoCodec: '',
    audioCodec: '',
    uptimeSec: 0,
    previewUrl: ''
  },
  relays: {},
  chatStatus: {},
  viewers: {},
  auth: {},
  studio: { encoding: false },
  recording: { ...IDLE_RECORDING },
  broadcasting: false,
  sessionStartedAt: null
}

function fmtDuration(sec: number): string {
  const h = Math.floor(sec / 3600)
  const m = Math.floor((sec % 3600) / 60)
  const s = sec % 60
  return [h, m, s].map((n) => String(n).padStart(2, '0')).join(':')
}

export default function App() {
  const [config, setConfig] = useState<AppConfig | null>(null)
  const [snapshot, setSnapshot] = useState<Snapshot>(emptySnapshot)
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [logs, setLogs] = useState<LogEntry[]>([])
  const [activity, setActivity] = useState<ActivityEvent[]>([])
  const [editing, setEditing] = useState(false)
  const [drag, setDrag] = useState<{ id: PanelId; region: PanelRegion; index: number } | null>(null)
  const regionRefs = useRef<Record<PanelRegion, HTMLDivElement | null>>({
    left: null,
    center: null,
    right: null
  })
  const panelRefs = useRef(new Map<PanelId, HTMLDivElement>())
  const workspaceRef = useRef<HTMLDivElement>(null)
  /** The boundary being dragged and its live width, or null when idle. */
  const [sizing, setSizing] = useState<{ edge: ResizeEdge; width: number } | null>(null)
  /** The rows of columns, by the group they belong to, for measuring. */
  const rowRefs = useRef(new Map<string, HTMLDivElement>())
  /**
   * The heights being dragged: the live `flex` of the two neighbours either
   * side of the handle, by panel id, or by `row:` and a group for its columns.
   */
  const [heights, setHeights] = useState<Record<string, number> | null>(null)
  // Held until the saved layout comes back rather than dropped on release, so
  // the panels do not spring to their old heights for the moment in between.
  useEffect(() => setHeights(null), [config])
  const [view, setView] = useState<View>('broadcast')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [accountOpen, setAccountOpen] = useState(false)
  const [account, setAccount] = useState<AccountState | null>(null)
  const [focusPlatform, setFocusPlatform] = useState<string | null>(null)
  const [encoders, setEncoders] = useState<string[]>([])
  const [ffmpegPath, setFfmpegPath] = useState('')
  const [ingestInfo, setIngestInfo] = useState({ ingestUrl: '', streamKey: '', previewUrl: '' })
  const [maximized, setMaximized] = useState(false)
  const [toasts, setToasts] = useState<{ id: number; text: string; kind: 'ok' | 'err' }[]>([])
  const [update, setUpdate] = useState<UpdateState | null>(null)
  /** The version whose update notice was closed; a later version shows again. */
  const [updateHidden, setUpdateHidden] = useState('')
  const [unreadChat, setUnreadChat] = useState(0)
  // The destination whose login is on screen, and whichever auth action is in
  // flight so its buttons can disable without blocking the rest of the UI.
  const [connecting, setConnecting] = useState<string | null>(null)
  const [authBusy, setAuthBusy] = useState<string | null>(null)
  /** Ids the user has waved away this session, so the banner asks only once. */
  const [dismissedStale, setDismissedStale] = useState<Set<string>>(new Set())
  const toastId = useRef(0)
  /** A game seen in front that the destinations are not set to yet. */
  const [gameSuggestion, setGameSuggestion] = useState<GameSuggestion | null>(null)
  const [settingGame, setSettingGame] = useState(false)
  /** The source selected on the stage and in the sources list. */
  const [selection, setSelection] = useState<string[]>([])
  /** The source selected last: the one the handles and the single-source dialogs belong to. */
  const selectedSource = selection[selection.length - 1] ?? null
  /** Selects one source; with `add`, puts it in the selection or takes it out. */
  const selectSource = useCallback((id: string | null, add = false) => {
    setSelection((current) =>
      id === null ? [] : !add ? [id] : current.includes(id) ? current.filter((x) => x !== id) : [...current, id]
    )
  }, [])
  const setSelectedSource = selectSource
  /**
   * The source dialog: `target` is `'add'` or the id of the source being
   * edited. `key` is new on every open, so a dialog reopened while the last one
   * is still animating out starts clean instead of inheriting its half-filled
   * form.
   */
  const [sourceModal, setSourceModal] = useState<{ key: number; target: string } | null>(null)
  const sourceModalKey = useRef(0)
  /** The pack dialog: exporting, or installing a pack that has been opened. */
  const [packModal, setPackModal] = useState<{ opened: OpenedPack | null } | null>(null)
  /** A source open in one of its other dialogs: transform, filters or the alert studio. */
  const [sourceTool, setSourceTool] = useState<{
    tool: 'transform' | 'filters' | 'alert' | 'interact'
    id: string
  } | null>(null)
  /** The dialog that brings scenes over from Streamlabs. */
  const [importOpen, setImportOpen] = useState(false)
  /** The source being renamed in the sources list. */
  const [renamingSource, setRenamingSource] = useState<string | null>(null)
  /**
   * Scenes as they were before each recent edit, and after each one undone.
   * `at` is when the last edit landed: a drag is dozens of edits, and they are
   * one step to undo.
   */
  const history = useRef<{ past: Scene[][]; future: Scene[][]; at: number }>({
    past: [],
    future: [],
    at: 0
  })
  const [historyVersion, setHistoryVersion] = useState(0)
  const studioRef = useRef<StudioConfig | null>(null)
  /** A studio edit that has been applied on screen but not yet written out. */
  const studioSave = useRef<{ timer: number | null; pending: StudioConfig | null }>({
    timer: null,
    pending: null
  })
  // Read by listeners registered once at mount, which would otherwise only
  // ever see the mode the app started in.
  const studioMode = useRef(false)
  const compositorVersion = useSyncExternalStore(compositor.subscribe, compositor.getVersion)

  const toast = useCallback((text: string, kind: 'ok' | 'err' = 'ok') => {
    const id = ++toastId.current
    setToasts((t) => [...t, { id, text, kind }])
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 3200)
  }, [])

  /* ---------------- studio ---------------- */

  /**
   * Takes a config handed back by the main process.
   *
   * Studio edits are shown immediately and written a moment later, so a config
   * returned in between still carries the studio as it was. Laying the pending
   * edit back over it keeps a drag from snapping back mid-gesture.
   */
  const acceptConfig = useCallback((next: AppConfig) => {
    const pending = studioSave.current.pending
    setConfig(pending ? { ...next, studio: pending } : next)
  }, [])

  const flushStudio = useCallback(() => {
    const save = studioSave.current
    if (save.timer) clearTimeout(save.timer)
    save.timer = null
    const pending = save.pending
    save.pending = null
    if (pending) void window.hydracast.saveStudio(pending)
  }, [])

  /**
   * Applies a studio edit now and saves it shortly after. Dragging a source or
   * a fader produces dozens of edits a second; this turns them into one write.
   */
  const updateStudio = useCallback(
    (next: StudioConfig, immediate = false, remember = true) => {
      const before = studioRef.current
      // Only what the editor arranges is remembered: in studio mode that is
      // the draft, so undoing never reaches past a push to what is on air.
      if (remember && before && !!before.draft === !!next.draft && before.collection.id === next.collection.id) {
        const was = editedStudio(before).scenes
        if (was !== editedStudio(next).scenes) {
          const h = history.current
          const now = Date.now()
          if (now - h.at > 600) {
            h.past.push(was)
            if (h.past.length > 100) h.past.shift()
            setHistoryVersion((v) => v + 1)
          }
          h.future = []
          h.at = now
        }
      } else if (remember && before && !!before.draft !== !!next.draft) {
        // Entering or leaving studio mode changes what "the scenes" are.
        history.current = { past: [], future: [], at: 0 }
        setHistoryVersion((v) => v + 1)
      }
      if (before && before.collection.id !== next.collection.id) {
        // Another collection's scenes are not a step back from this one's.
        history.current = { past: [], future: [], at: 0 }
        setHistoryVersion((v) => v + 1)
      }
      studioRef.current = next
      setConfig((c) => (c ? { ...c, studio: next } : c))
      const save = studioSave.current
      save.pending = next
      if (save.timer) clearTimeout(save.timer)
      if (immediate) flushStudio()
      else save.timer = window.setTimeout(flushStudio, 250)
    },
    [flushStudio]
  )

  useEffect(() => {
    window.addEventListener('beforeunload', flushStudio)
    return () => window.removeEventListener('beforeunload', flushStudio)
  }, [flushStudio])

  const studio = config?.studio
  studioMode.current = !!studio?.enabled
  studioRef.current = studio ?? null

  /** Steps the scenes back to before the last edit, or forward again. */
  const travel = useCallback(
    (back: boolean) => {
      const current = studioRef.current
      const h = history.current
      const from = back ? h.past : h.future
      const scenes = from.pop()
      if (!current || !scenes) return
      const view = editedStudio(current)
      ;(back ? h.future : h.past).push(view.scenes)
      h.at = 0
      // The scene on show stays on show, unless the step removes it.
      const activeSceneId = scenes.some((s) => s.id === view.activeSceneId)
        ? view.activeSceneId
        : scenes[0].id
      updateStudio(commitEdit(current, { ...view, scenes, activeSceneId }), true, false)
      setHistoryVersion((v) => v + 1)
    },
    [updateStudio]
  )

  const editHistory: EditHistory = useMemo(
    () => ({
      canUndo: history.current.past.length > 0,
      canRedo: history.current.future.length > 0,
      undo: () => travel(true),
      redo: () => travel(false)
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [historyVersion, travel]
  )

  // Ctrl+Z and Ctrl+Y work wherever the studio is in view, but never steal
  // the keys from a box that is being typed in.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (!e.ctrlKey || e.altKey || !studioMode.current) return
      const target = e.target as HTMLElement | null
      if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return
      const key = e.key.toLowerCase()
      if (key === 'z' && !e.shiftKey) travel(true)
      else if (key === 'y' || (key === 'z' && e.shiftKey)) travel(false)
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [travel])

  const openSourceModal = useCallback((target: string) => {
    const current = studioRef.current
    const source =
      target !== 'add' && current
        ? activeScene(editedStudio(current)).sources.find((s) => s.id === target)
        : undefined
    // An alert box has a studio of its own in place of a list of settings.
    if (source?.kind === 'alert') {
      setSourceTool({ tool: 'alert', id: target })
      return
    }
    setSourceModal({ key: ++sourceModalKey.current, target })
  }, [])

  const openSourceTool = useCallback(
    (tool: SourceTool, id: string) => {
      if (tool === 'properties') openSourceModal(id)
      else setSourceTool({ tool, id })
    },
    [openSourceModal]
  )

  // Hotkeys that are about the scenes or the mixer arrive here; going live,
  // recording and replays are handled by the main process itself.
  useEffect(() => {
    refreshDisplays()
    return window.hydracast.onHotkey((action) => {
      const current = studioRef.current
      if (!current?.enabled) return
      if (action === 'studio-mode') {
        updateStudio(current.draft ? leaveStudioMode(current) : resetDraft(current), true)
      } else if (action === 'push') {
        if (current.draft) updateStudio(pushDraft(current), true)
      } else if (action.startsWith('scene:')) {
        const id = action.slice(6)
        const view = editedStudio(current)
        if (view.scenes.some((s) => s.id === id) && view.activeSceneId !== id) {
          updateStudio(commitEdit(current, { ...view, activeSceneId: id }), true)
          setSelection([])
        }
      } else if (action.startsWith('mute:')) {
        const id = action.slice(5)
        const channel = current.audio.channels.find((c) => c.id === id)
        // A strip that follows the scene is muted in the scene on air.
        if (channel) {
          updateStudio(patchChannel(current, id, { muted: !channelLevel(current, channel).muted }), true)
        }
      }
    })
  }, [updateStudio])

  /** Changes a source of the scene being edited, wherever the change comes from. */
  const patchEditedSource = useCallback(
    (id: string, change: Partial<SceneSource>) => {
      const current = studioRef.current
      if (!current) return
      const view = editedStudio(current)
      updateStudio(commitEdit(current, patchSource(view, activeScene(view).id, id, change)))
    },
    [updateStudio]
  )

  // The compositor follows the config rather than being driven by the panels,
  // so it keeps painting whichever of them happen to be on screen.
  useEffect(() => {
    if (!studio) return
    if (studio.enabled) compositor.apply(studio)
    else compositor.suspend()
  }, [studio])

  // A source's box hugs its content. When a capture opens, or a window changes
  // shape, the box is pulled in to the picture so the selection outline and the
  // snapping edges are the picture's own rather than a letterbox around it.
  useEffect(() => {
    if (!studio?.enabled) return
    // In studio mode it is the scenes being arranged that are kept snug; what
    // is on air is left exactly as it was pushed.
    const view = editedStudio(studio)
    const scene = activeScene(view)
    let next = view
    for (const source of scene.sources) {
      // Brought in from another program and still waiting to learn how big its
      // content is: now that it is known, it is given the place it had there.
      if (source.importFit) {
        const size = source.importFit.textHeight ? compositor.naturalSize(source) : compositor.fullSize(source)
        if (size) next = patchSource(next, scene.id, source.id, resolveImportFit(source, size))
        continue
      }
      if (!hugsItsContent(source)) continue
      const natural = compositor.naturalSize(source)
      if (!natural || hugsContent(source, natural.width, natural.height)) continue
      const rect = containRect(source, natural.width, natural.height)
      next = patchSource(next, scene.id, source.id, {
        x: Math.round(rect.x),
        y: Math.round(rect.y),
        width: Math.round(rect.width),
        height: Math.round(rect.height)
      })
    }
    // Not an edit of the user's, so not a step to undo.
    if (next !== view) updateStudio(commitEdit(studio, next), false, false)
  }, [studio, compositorVersion, updateStudio])

  // The widgets draw from the same chat, activity and viewer data the panels
  // show, so what is on stream always agrees with what is in the app.
  useEffect(() => {
    compositor.setFeed({
      messages,
      activity,
      viewers: totalViewers(snapshot.viewers),
      sessionStartedAt: snapshot.sessionStartedAt,
      destinations: Object.fromEntries((config?.platforms ?? []).map((p) => [p.id, p.name]))
    })
  }, [messages, activity, snapshot.viewers, snapshot.sessionStartedAt, config?.platforms])

  const submitSource = (source: SceneSource, keepOpen = false): void => {
    if (!studio) return
    const view = editedStudio(studio)
    const scene = activeScene(view)
    const exists = scene.sources.some((s) => s.id === source.id)
    updateStudio(
      commitEdit(
        studio,
        exists ? patchSource(view, scene.id, source.id, source) : addSource(view, scene.id, source)
      )
    )
    setSelectedSource(source.id)
    if (!keepOpen) setSourceModal(null)
    // A new alert box goes straight to its studio, where it is given its look.
    if (!exists && source.kind === 'alert') setSourceTool({ tool: 'alert', id: source.id })
  }

  /* ---------------- bootstrap + subscriptions ---------------- */

  useEffect(() => {
    const api = window.hydracast
    void (async () => {
      const loaded = await api.getConfig()
      const current = await api.getSnapshot()
      setConfig(loaded)
      setSnapshot(current)
      // A reload mid-broadcast leaves the encoder waiting on a recording that
      // died with the old page; hand it a new one.
      if (loaded.studio.enabled && current.studio.encoding) {
        compositor.apply(loaded.studio)
        void api.restartStudio()
      }
      setMessages(await api.getChatHistory())
      setLogs(await api.getLogs())
      setActivity(await api.getActivity())
      setIngestInfo(await api.getIngestInfo())
      setFfmpegPath(await api.getFfmpegPath())
      setEncoders(await api.detectEncoders())
    })()

    const offSnapshot = api.onSnapshot(setSnapshot)
    const offChat = api.onChatMessage((m) => setMessages((prev) => [...prev.slice(-499), m]))
    const offLog = api.onLog((l) => setLogs((prev) => [...prev.slice(-399), l]))
    const offUpdate = api.onUpdate(setUpdate)
    void api.getUpdate().then(setUpdate)
    const offActivity = api.onActivity((e) => setActivity((prev) => [...prev.slice(-399), e]))
    const offConfig = api.onConfig(acceptConfig)
    const offEncode = api.onStudioEncode((generation) => {
      if (generation > 0) compositor.startEncoding(generation)
      else compositor.stopEncoding()
    })
    const offWindow = api.onWindowState((s) => setMaximized(s.maximized))
    const offGame = api.onGameSuggestion(setGameSuggestion)
    const offSaved = api.onRecordingSaved((file, kind) =>
      toast(`${kind === 'replay' ? 'Replay' : 'Recording'} saved - ${file.split(/[\\/]/).pop()}`)
    )
    void api.getAccount().then(setAccount)
    const offAccount = api.onAccount(setAccount)
    const offPublish = api.onIngestPublish((publishing) => {
      // In studio mode the publisher is Hydracast itself, and Go live has
      // already said what is happening.
      if (studioMode.current) return
      toast(
        publishing ? 'Streamlabs connected' : 'Streamlabs disconnected',
        publishing ? 'ok' : 'err'
      )
    })

    return () => {
      offSnapshot()
      offChat()
      offLog()
      offUpdate()
      offActivity()
      offConfig()
      offEncode()
      offWindow()
      offGame()
      offSaved()
      offAccount()
      offPublish()
    }
  }, [toast, acceptConfig])

  // Track unread chat while the user is on another view.
  useEffect(() => {
    if (view === 'broadcast') setUnreadChat(0)
  }, [view, messages.length])

  useEffect(() => {
    if (view !== 'broadcast') setUnreadChat((n) => n + 1)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages.length])

  useEffect(() => {
    if (config) document.documentElement.dataset.theme = config.settings.theme
  }, [config?.settings.theme])

  // The device flow finishes in the main process; close the modal when the
  // account it was waiting for actually arrives.
  useEffect(() => {
    if (!connecting) return
    const state = snapshot.auth[connecting]?.state
    if (state === 'connected') {
      const name = snapshot.auth[connecting]?.account?.displayName
      setConnecting(null)
      toast(name ? `Connected as ${name}` : 'Account connected')
    }
  }, [snapshot.auth, connecting, toast])

  /* ---------------- actions ---------------- */

  const patchPlatform = async (
    id: string,
    patch: Parameters<typeof window.hydracast.updatePlatform>[1]
  ) => {
    acceptConfig(await window.hydracast.updatePlatform(id, patch))
  }

  const saveConfig = async (next: AppConfig) => {
    // The whole config is about to be written, studio included, so a studio
    // edit still waiting on its timer is superseded rather than replayed.
    const save = studioSave.current
    if (save.timer) clearTimeout(save.timer)
    save.timer = null
    save.pending = null
    setConfig(await window.hydracast.saveConfig(next))
    setIngestInfo(await window.hydracast.getIngestInfo())
    setFfmpegPath(await window.hydracast.getFfmpegPath())
    setSettingsOpen(false)
    setFocusPlatform(null)
    toast('Configuration saved')
  }

  const addPlatform = async (kind: PlatformKind) => {
    acceptConfig(await window.hydracast.addPlatform(kind))
  }

  const removePlatform = async (id: string) => {
    acceptConfig(await window.hydracast.removePlatform(id))
    toast('Destination removed')
  }

  /**
   * Starts a login. The main process drives the device flow and reports through
   * the snapshot, so this only has to open the modal and wait.
   */
  /**
   * Logins that lapsed while the app was closed, minus any the user waved away.
   * Keyed off `needsReconnect` rather than the error state, so an abandoned
   * connect attempt never raises the banner.
   */
  const staleLogins = useMemo(
    () =>
      (config?.platforms ?? []).filter(
        (p) => snapshot.auth[p.id]?.needsReconnect && !dismissedStale.has(p.id)
      ),
    [config, snapshot.auth, dismissedStale]
  )

  const connectAccount = async (id: string, oauth?: OAuthClientConfig) => {
    setConnecting(id)
    setAuthBusy(id)
    try {
      await window.hydracast.connectAccount(id, oauth)
    } finally {
      setAuthBusy(null)
    }
  }

  const disconnectAccount = async (id: string) => {
    setAuthBusy(id)
    try {
      acceptConfig(await window.hydracast.disconnectAccount(id))
      toast('Account disconnected')
    } finally {
      setAuthBusy(null)
    }
  }

  const refreshStreamKey = async (id: string) => {
    setAuthBusy(id)
    try {
      acceptConfig(await window.hydracast.refreshStreamKey(id))
      toast('Stream key refreshed')
    } finally {
      setAuthBusy(null)
    }
  }

  /** Stable identity so the memoised composer is not re-rendered by the tick. */
  const sendChat = useCallback(
    (ids: string[], text: string) => window.hydracast.sendChat(ids, text),
    []
  )

  const acceptGame = async (): Promise<void> => {
    if (!gameSuggestion) return
    const { game } = gameSuggestion
    setSettingGame(true)
    try {
      const results = await window.hydracast.applyStreamInfo({ game })
      const failed = results.filter((r) => !r.ok)
      if (!results.length) toast('No connected destination can be updated', 'err')
      else if (!failed.length) toast(`Game set to ${game}`)
      else {
        const done = results.length - failed.length
        toast(`${failed[0].detail ?? 'One destination refused'}${done ? ` (${done} updated)` : ''}`, 'err')
      }
      // Whatever the outcome, the question has been answered.
      if (failed.length === results.length) window.hydracast.declineGame(game)
      setGameSuggestion(null)
    } catch (err) {
      toast((err as Error).message, 'err')
    } finally {
      setSettingGame(false)
    }
  }

  const declineGame = (): void => {
    if (!gameSuggestion) return
    window.hydracast.declineGame(gameSuggestion.game)
    setGameSuggestion(null)
  }

  const openPackModal = async (mode: 'export' | 'import'): Promise<void> => {
    if (mode === 'export') {
      setPackModal({ opened: null })
      return
    }
    const result = await window.hydracast.openPack()
    if (!result) return
    if (result.error || !result.ticket || !result.pack) {
      toast(result.error || 'This pack could not be read', 'err')
      return
    }
    setPackModal({ opened: { ticket: result.ticket, pack: result.pack, bytes: result.bytes ?? 0 } })
  }

  const copy = (text: string, label: string) => {
    void navigator.clipboard.writeText(text)
    toast(`${label} copied`)
  }

  /** Flattens the activity log into something pasteable into a bug report. */
  const logsAsText = (entries: LogEntry[]): string =>
    entries
      .map(
        (l) =>
          `${new Date(l.timestamp).toLocaleTimeString('en-GB')}  ${l.level.padEnd(7)} ${l.scope.padEnd(6)} ${l.message}`
      )
      .join('\n')

  const patchSettings = (patch: Partial<AppSettings>): void => {
    if (!config) return
    void saveConfig({ ...config, settings: { ...config.settings, ...patch } })
  }

  /**
   * Records a layout edit as an unsaved draft rather than writing it into the
   * selected layout. Nothing is ever saved by accident, and Default in
   * particular stays exactly as it shipped.
   */
  const editLayout = (next: LayoutValues): void => {
    patchSettings({ draftLayout: layoutValuesOf(next) })
  }

  const patchPanel = (id: PanelId, patch: Partial<PanelState>): void =>
    editLayout(withPanel(layout, id, patch))

  const selectLayout = (id: string): void => {
    if (!config) return
    // Selecting always discards the draft, so a layout is what it says it is.
    patchSettings({ activeLayoutId: id, draftLayout: null })
  }

  const saveLayout = (): void => {
    if (!config?.settings.draftLayout) return
    const active = config.settings.layouts.find((l) => l.id === config.settings.activeLayoutId)
    if (!active || active.builtIn) return
    const values = layoutValuesOf(config.settings.draftLayout)
    patchSettings({
      layouts: config.settings.layouts.map((l) => (l.id === active.id ? { ...l, ...values } : l)),
      draftLayout: null
    })
    toast(`Saved "${active.name}"`)
  }

  const saveLayoutAs = (name: string): void => {
    if (!config) return
    const unique = uniqueLayoutName(name, config.settings.layouts)
    const preset = {
      id: `layout-${Date.now().toString(36)}`,
      name: unique,
      ...layoutValuesOf(layout)
    }
    patchSettings({
      layouts: [...config.settings.layouts, preset],
      activeLayoutId: preset.id,
      draftLayout: null
    })
    toast(`Layout "${unique}" saved`)
  }

  const revertLayout = (): void => {
    patchSettings({ draftLayout: null })
    toast('Changes discarded')
  }

  const renameLayout = (id: string, name: string): void => {
    if (!config) return
    const target = config.settings.layouts.find((l) => l.id === id)
    if (!target || target.builtIn) return
    const unique = uniqueLayoutName(name, config.settings.layouts, id)
    patchSettings({
      layouts: config.settings.layouts.map((l) => (l.id === id ? { ...l, name: unique } : l))
    })
  }

  const deleteLayout = (id: string): void => {
    if (!config) return
    const target = config.settings.layouts.find((l) => l.id === id)
    // The built-in is the guaranteed way back and is never removable.
    if (!target || target.builtIn) return
    const layouts = config.settings.layouts.filter((l) => l.id !== id)
    const wasActive = config.settings.activeLayoutId === id
    patchSettings({
      layouts,
      activeLayoutId: wasActive ? DEFAULT_LAYOUT_ID : config.settings.activeLayoutId,
      draftLayout: wasActive ? null : config.settings.draftLayout
    })
    toast(`Layout "${target.name}" removed`)
  }

  /**
   * Drags a panel to a new column and position.
   *
   * The drop target is worked out from the rendered geometry rather than from
   * HTML5 drag events: the column under the pointer decides the region, and the
   * first panel whose vertical midpoint the pointer is above decides the index.
   * That keeps the indicator honest even as panels resize mid-drag.
   */
  const startPanelDrag = (id: PanelId, e: React.PointerEvent): void => {
    e.preventDefault()

    const targetAt = (x: number, y: number): { region: PanelRegion; index: number } => {
      // Tested right to left because the columns are laid out in that order, so
      // the first one whose left edge the pointer has passed is the one it is
      // over. The left column is the fallback and needs no measurement.
      const right = regionRefs.current.right?.getBoundingClientRect()
      const center = regionRefs.current.center?.getBoundingClientRect()
      const region: PanelRegion =
        right && x >= right.left ? 'right' : center && x >= center.left ? 'center' : 'left'

      const siblings = panelsIn(layout, region).filter((p) => p.id !== id)
      let index = siblings.length
      for (let i = 0; i < siblings.length; i++) {
        const el = panelRefs.current.get(siblings[i].id)
        if (!el) continue
        const r = el.getBoundingClientRect()
        if (y < r.top + r.height / 2) {
          index = i
          break
        }
      }
      return { region, index }
    }

    setDrag({ id, ...targetAt(e.clientX, e.clientY) })

    const onMove = (ev: PointerEvent): void => setDrag({ id, ...targetAt(ev.clientX, ev.clientY) })
    const onUp = (ev: PointerEvent): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      const target = targetAt(ev.clientX, ev.clientY)
      setDrag(null)
      editLayout(placePanel(layout, id, target.region, target.index))
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  /**
   * Drags one column boundary wider or narrower.
   *
   * Both columns are measured from their own right edge, which does not move
   * during a drag: the columns to the right of the one being sized have fixed
   * widths and are anchored to the workspace edge, so only the left column -
   * the flexible one - takes up the difference.
   *
   * The width is tracked locally for the duration of the drag and committed
   * once on release, so a resize costs one write rather than one per move.
   */
  const startResize = (edge: ResizeEdge) => (e: React.PointerEvent) => {
    e.preventDefault()
    const anchor =
      edge === 'right'
        ? workspaceRef.current?.getBoundingClientRect().right
        : regionRefs.current.center?.getBoundingClientRect().right
    if (anchor === undefined) return

    const [min, max] = edge === 'right' ? [MIN_CHAT_W, MAX_CHAT_W] : [MIN_CENTER_W, MAX_CENTER_W]
    const clamp = (x: number): number => Math.round(Math.min(max, Math.max(min, anchor - x)))

    setSizing({ edge, width: clamp(e.clientX) })
    const onMove = (ev: PointerEvent): void => setSizing({ edge, width: clamp(ev.clientX) })
    const onUp = (ev: PointerEvent): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      const next = clamp(ev.clientX)
      setSizing(null)
      editLayout(
        edge === 'right' ? { ...layout, chatWidth: next } : { ...layout, centerWidth: next }
      )
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  /**
   * Drags the boundary between two things stacked on top of one another: two
   * panels, or a stretched panel and the row of columns it lies across.
   *
   * The two share out what they had between them, so nothing else in the
   * stack moves. A row of columns keeps a fixed `flex`; when one is dragged,
   * the stretched panels beside it are rescaled instead so that it still does.
   */
  const startRowResize = (above: string, below: string, bands: PanelId[]) => (e: React.PointerEvent) => {
    e.preventDefault()
    const measure = (key: string): number =>
      (key.startsWith('row:')
        ? rowRefs.current.get(key.slice(4))
        : panelRefs.current.get(key as PanelId)
      )?.getBoundingClientRect().height ?? 0
    const flexOf = (key: string): number =>
      key.startsWith('row:') ? COLUMNS_FLEX : (layout.panels.find((p) => p.id === key)?.flex ?? 1)

    const [ha, hb] = [measure(above), measure(below)]
    if (ha + hb < MIN_PANEL_H * 2) return
    const total = flexOf(above) + flexOf(below)
    const from = e.clientY
    const at = (y: number): Record<string, number> => {
      const height = Math.min(ha + hb - MIN_PANEL_H, Math.max(MIN_PANEL_H, ha + y - from))
      const share = (total * height) / (ha + hb)
      return { [above]: share, [below]: total - share }
    }

    setHeights(at(e.clientY))
    const onMove = (ev: PointerEvent): void => setHeights(at(ev.clientY))
    const onUp = (ev: PointerEvent): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      const next = at(ev.clientY)
      setHeights(next)
      const row = [above, below].find((key) => key.startsWith('row:'))
      const scale = row ? COLUMNS_FLEX / next[row] : 1
      editLayout({
        ...layout,
        panels: layout.panels.map((p) => {
          const flex = next[p.id] ?? (row && bands.includes(p.id) ? p.flex : undefined)
          return flex === undefined ? p : { ...p, flex: Math.round(flex * scale * 1000) / 1000 }
        })
      })
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  const platforms = config?.platforms ?? []
  const layout: LayoutValues = config
    ? activeLayout(config.settings)
    : { chatFontSize: 13.5, chatWidth: MIN_CHAT_W, centerWidth: MIN_CENTER_W, panels: [] }
  // The dragged width wins while a drag is in flight; the saved one otherwise.
  const chatWidth = sizing?.edge === 'right' ? sizing.width : layout.chatWidth
  const centerWidth = sizing?.edge === 'center' ? sizing.width : layout.centerWidth
  const liveCount = useMemo(
    () => Object.values(snapshot.relays).filter((r) => r.status === 'live').length,
    [snapshot.relays]
  )
  const enabledCount = platforms.filter((p) => p.enabled).length
  const sessionSec = snapshot.sessionStartedAt
    ? Math.floor((Date.now() - snapshot.sessionStartedAt) / 1000)
    : 0
  const totalOut = useMemo(
    () =>
      Object.values(snapshot.relays)
        .filter((r) => r.status === 'live')
        .reduce((sum, r) => sum + r.bitrateKbps, 0),
    [snapshot.relays]
  )
  // Summed across the live destinations that report one; -1 while none does.
  const viewerTotal = useMemo(() => totalViewers(snapshot.viewers), [snapshot.viewers])
  const avgLatency = useMemo(() => {
    const values = Object.values(snapshot.relays)
      .map((r) => r.latencyMs)
      .filter((v) => v >= 0)
    if (!values.length) return -1
    return Math.round(values.reduce((a, b) => a + b, 0) / values.length)
  }, [snapshot.relays])

  if (!config) {
    return (
      <div className="app">
        <div className="aurora">
          <span />
          <span />
          <span />
        </div>
        <div style={{ display: 'grid', placeItems: 'center', height: '100%' }}>
          <div className="waiting-ring" />
        </div>
      </div>
    )
  }

  // Every column is kept while a panel is being dragged, so that an empty one
  // is there to be dropped into.
  const arranged = arrangePanels(layout, !!drag)
  const nothingShown = layout.panels.every((p) => !p.visible)

  /**
   * The handle between two things stacked on one another, or nothing where
   * there is no height to share out: beside a rolled-up panel, or mid-drag.
   */
  const heightHandle = (above: string, below: string, bands: PanelId[] = []): JSX.Element | null => {
    const rolledUp = (key: string): boolean =>
      !key.startsWith('row:') && !!layout.panels.find((p) => p.id === key)?.collapsed
    if (drag || rolledUp(above) || rolledUp(below)) return null
    const dragging = !!heights && above in heights && below in heights
    return (
      <div
        key={`height-${above}-${below}`}
        className={`hsplit ${dragging ? 'dragging' : ''}`}
        onPointerDown={startRowResize(above, below, bands)}
        title="Drag to resize"
      />
    )
  }

  /**
   * Renders a column's panels: with the drop indicator at the pending index
   * while one is being dragged, and a height handle between each pair otherwise.
   */
  const withDropLine = (panels: PanelState[], region: PanelRegion): (JSX.Element | null)[] => {
    const out: (JSX.Element | null)[] = []
    const showAt = drag && drag.region === region ? drag.index : -1
    const rest = panels.filter((p) => p.id !== drag?.id)

    rest.forEach((panel, i) => {
      if (i === showAt) out.push(<div key={`drop-${i}`} className="drop-line" />)
      if (i > 0) out.push(heightHandle(rest[i - 1].id, panel.id))
      out.push(renderPanel(panel))
    })
    if (showAt >= rest.length) out.push(<div key="drop-end" className="drop-line" />)
    return out
  }

  /** The width a cell is held to when it is not the one taking up the slack. */
  const widthOf = (cell: ArrangedColumn | ArrangedGroup): number => {
    // A group is as wide as the columns it covers, including one emptied by
    // stretching: the panel stretched out of it still lies across its width.
    return regionsOf(cell).reduce(
      (sum, region, i) => sum + (region === 'center' ? centerWidth : chatWidth) + (i ? SPLITTER_SPACE : 0),
      0
    )
  }

  /** Renders columns side by side, with the boundary between each pair draggable. */
  const renderRow = (group: ArrangedGroup, name: string): JSX.Element => {
    // The left column takes up the slack; where a row has none, its first does.
    const slack = Math.max(0, group.cells.findIndex((cell) => regionsOf(cell).includes('left')))
    return (
      <div
        key={`row-${name}`}
        className="workspace-row"
        style={{ flex: `${(heights?.[`row:${name}`] ?? COLUMNS_FLEX) * 100} 1 0` }}
        ref={(el) => {
          if (el) rowRefs.current.set(name, el)
          else rowRefs.current.delete(name)
        }}
      >
        {group.cells.map((cell, i) => {
          const edge = regionsOf(cell)[0] as ResizeEdge
          const size = i === slack ? { flex: '1 1 0' } : { width: widthOf(cell), flex: '0 0 auto' }
          return (
            <Fragment key={regionsOf(cell).join('+')}>
              {i > 0 && (
                <div
                  className={`splitter ${sizing?.edge === edge ? 'dragging' : ''}`}
                  onPointerDown={startResize(edge)}
                  title="Drag to resize"
                />
              )}
              {isGroup(cell) ? (
                <div className="merged-columns" style={size}>
                  {renderGroup(cell, 'pair')}
                </div>
              ) : (
                <div
                  className={
                    cell.region === 'left'
                      ? 'workspace-left'
                      : cell.region === 'center'
                        ? 'center-column'
                        : 'chat-column'
                  }
                  style={size}
                  ref={(el) => (regionRefs.current[cell.region] = el)}
                >
                  {withDropLine(cell.panels, cell.region)}
                </div>
              )}
            </Fragment>
          )
        })}
      </div>
    )
  }

  /** Renders a group: its stretched panels, with its columns between them. */
  const renderGroup = (group: ArrangedGroup, name: string): (JSX.Element | null)[] => {
    const bands = [...group.above, ...group.below].map((p) => p.id)
    const row = `row:${name}`
    const out: (JSX.Element | null)[] = []
    group.above.forEach((panel, i) => {
      out.push(renderPanel(panel))
      out.push(heightHandle(panel.id, group.above[i + 1]?.id ?? row, bands))
    })
    out.push(renderRow(group, name))
    group.below.forEach((panel, i) => {
      out.push(heightHandle(group.below[i - 1]?.id ?? row, panel.id, bands))
      out.push(renderPanel(panel))
    })
    return out
  }

  /** Renders one panel inside the shared shell. */
  const renderPanel = (panel: PanelState): JSX.Element => {
    let body: JSX.Element | null = null
    let actions: JSX.Element | null = null

    if (panel.id === 'preview' && config.studio.enabled) {
      body = (
        <StudioPreview
          studio={config.studio}
          quality={config.settings.previewQuality}
          selectedId={selectedSource}
          selectedIds={selection}
          onSelect={selectSource}
          onSelectAll={setSelection}
          onChange={updateStudio}
          onAdd={() => openSourceModal('add')}
          onImport={() => setImportOpen(true)}
          onEdit={openSourceModal}
          onTool={openSourceTool}
          onRename={setRenamingSource}
          history={editHistory}
          broadcasting={snapshot.broadcasting}
          encoding={snapshot.studio.encoding}
          ingest={snapshot.ingest}
          destinationCount={liveCount}
        />
      )
      actions = (
        <select
          className="input sm panel-select"
          value={config.settings.previewQuality}
          onChange={(e) => patchSettings({ previewQuality: e.target.value as PreviewQuality })}
          title="How much work goes into this preview. Your stream and recordings stay at full quality."
        >
          <option value="full">Preview: Full</option>
          <option value="low">Preview: Low</option>
          <option value="off">Preview: Off</option>
        </select>
      )
    } else if (panel.id === 'preview') {
      body = (
        <PreviewPane
          ingest={snapshot.ingest}
          broadcasting={snapshot.broadcasting}
          ingestUrl={ingestInfo.ingestUrl}
          streamKey={ingestInfo.streamKey}
          destinationCount={liveCount}
        />
      )
    } else if (panel.id === 'scenes') {
      body = (
        <StudioPanel
          studio={config.studio}
          selectedId={selectedSource}
          selectedIds={selection}
          onSelect={selectSource}
          onSelectAll={setSelection}
          onChange={updateStudio}
          onAdd={() => openSourceModal('add')}
          onEdit={openSourceModal}
          onTool={openSourceTool}
          renamingSource={renamingSource}
          onRenameSource={setRenamingSource}
          history={editHistory}
          onEnable={() => updateStudio({ ...config.studio, enabled: true }, true)}
          onPack={(mode) => void openPackModal(mode)}
          onImport={() => setImportOpen(true)}
        />
      )
      if (config.studio.enabled) {
        actions = (
          <button
            className="btn sm ghost"
            onClick={() => updateStudio({ ...config.studio, enabled: false }, true)}
            title="Take the stream from Streamlabs or OBS instead of the built-in studio"
          >
            Use Streamlabs / OBS
          </button>
        )
      }
    } else if (panel.id === 'destinations') {
      body = (
        <div className="platforms">
          <AnimatePresence mode="popLayout">
            {platforms.map((p) => (
              <PlatformCard
                key={p.id}
                platform={p}
                stats={snapshot.relays[p.id]}
                viewers={snapshot.viewers[p.id]}
                encoders={encoders}
                onPatch={(patch) => void patchPlatform(p.id, patch)}
                onStart={() => void window.hydracast.startRelay(p.id)}
                onStop={() => void window.hydracast.stopRelay(p.id)}
                onConfigure={() => {
                  setFocusPlatform(p.id)
                  setSettingsOpen(true)
                }}
              />
            ))}
          </AnimatePresence>

          {platforms.length === 0 && (
            <div className="empty-state">
              <AlertIcon size={26} />
              <div>No destinations yet.</div>
              <button className="btn primary" onClick={() => setSettingsOpen(true)}>
                Add your first platform
              </button>
            </div>
          )}
        </div>
      )
    } else if (panel.id === 'chat') {
      body = (
        <ChatPane
          messages={messages}
          platforms={platforms}
          chatStatus={snapshot.chatStatus}
          auth={snapshot.auth}
          onSend={sendChat}
          fontSize={layout.chatFontSize}
          onFontSize={(chatFontSize) => editLayout({ ...layout, chatFontSize })}
          onClear={() => {
            void window.hydracast.clearChat()
            setMessages([])
          }}
          onReconnect={(id) => {
            void window.hydracast.reconnectChat(id)
            toast('Reconnecting chat')
          }}
        />
      )
    } else {
      body = (
        <ActivityPane
          events={activity}
          platforms={platforms}
          fontSize={layout.chatFontSize}
          onClear={() => {
            void window.hydracast.clearActivity()
            setActivity([])
          }}
        />
      )
    }

    const widest = maxSpan(panel.region)
    const span = Math.min(widest, Math.max(1, panel.span ?? 1))
    const nextSpan = span >= widest ? 1 : span + 1

    return (
      <PanelFrame
        key={panel.id}
        // The height being dragged wins while a drag is in flight.
        panel={heights && panel.id in heights ? { ...panel, flex: heights[panel.id] } : panel}
        still={!!heights || !!sizing}
        title={PANEL_TITLES[panel.id]}
        editing={editing}
        dragging={drag?.id === panel.id}
        frameRef={(el) => {
          if (el) panelRefs.current.set(panel.id, el)
          else panelRefs.current.delete(panel.id)
        }}
        onToggleCollapse={() => patchPanel(panel.id, { collapsed: !panel.collapsed })}
        onDragStart={(e) => startPanelDrag(panel.id, e)}
        onHide={() => patchPanel(panel.id, { visible: false })}
        onSpan={widest > 1 ? () => patchPanel(panel.id, { span: nextSpan }) : undefined}
        spanTitle={
          nextSpan === 1
            ? 'Back to one column'
            : nextSpan === PANEL_REGIONS.length
              ? 'Stretch across every column'
              : 'Stretch across the next column'
        }
        actions={actions}
      >
        {body}
      </PanelFrame>
    )
  }

  return (
    <div className="app">
      <div className="aurora">
        <span />
        <span />
        <span />
      </div>

      {/* ---------------- a newer version ---------------- */}
      {update && update.version && update.version !== updateHidden && (update.phase === 'ready' || update.phase === 'available') && (
        <div className="update-bar">
          {update.phase === 'ready' ? (
            <>
              <span>
                <b>Hydracast {update.version} is ready.</b> It installs when you close Hydracast
                {snapshot.broadcasting ? ' - finish your broadcast first.' : ', or now.'}
              </span>
              <button
                className="btn sm primary"
                disabled={snapshot.broadcasting}
                title={snapshot.broadcasting ? 'Not while you are live' : undefined}
                onClick={() => void window.hydracast.installUpdate()}
              >
                Restart and update
              </button>
            </>
          ) : (
            <>
              <span>
                <b>Hydracast {update.version} is out.</b> This portable copy cannot update itself - download the new one.
              </span>
              <button className="btn sm primary" onClick={() => void window.hydracast.openExternal(`${DEFAULT_SITE_URL}/download/portable`)}>
                Download
              </button>
            </>
          )}
          <button className="btn sm ghost" onClick={() => setUpdateHidden(update.version ?? '')}>
            Later
          </button>
        </div>
      )}

      {/* ---------------- title bar ---------------- */}
      <div className="titlebar">
        <div className="brand">
          <div className="brand-mark">
            <BroadcastIcon size={15} />
          </div>
          Hydracast
          <span className="dim" style={{ fontSize: 12 }}>
            multistream relay
          </span>
        </div>

        <div className="titlebar-center">
          <span className="pill">
            <span className={`dot ${snapshot.ingest.listening ? 'ok' : 'err'}`} />
            {snapshot.ingest.listening ? 'Ingest ready' : 'Ingest offline'}
          </span>
          <span className="pill">
            <span className={`dot ${snapshot.ingest.publishing ? 'live' : ''}`} />
            {config.studio.enabled
              ? snapshot.ingest.publishing
                ? 'Studio encoding'
                : 'Studio ready'
              : snapshot.ingest.publishing
                ? 'Streamlabs connected'
                : 'Awaiting encoder'}
          </span>
          {snapshot.broadcasting && (
            <motion.span
              className="live-badge"
              initial={{ scale: 0.85, opacity: 0 }}
              animate={{ scale: 1, opacity: 1 }}
            >
              <span className="ring" />
              ON AIR
            </motion.span>
          )}
        </div>

        <div className="titlebar-tools">
          <LayoutMenu
            layouts={config.settings.layouts}
            activeId={config.settings.activeLayoutId}
            dirty={isLayoutDirty(config.settings)}
            label={layoutLabel(config.settings)}
            onSelect={selectLayout}
            onSave={saveLayout}
            onSaveAs={saveLayoutAs}
            onRevert={revertLayout}
            onRename={renameLayout}
            onDelete={deleteLayout}
          />
          <PanelMenu
            panels={layout.panels}
            // A panel that comes back is opened up, so it is plain that it did.
            onToggle={(id, visible) => patchPanel(id, visible ? { visible, collapsed: false } : { visible })}
          />
          <button
            className={`btn icon sm ghost ${editing ? 'active' : ''}`}
            onClick={() => setEditing((v) => !v)}
            title={editing ? 'Finish editing the layout' : 'Edit layout'}
          >
            <PenIcon size={15} />
          </button>
        </div>

        <div className="win-controls">
          <button className="win-btn" onClick={() => window.hydracast.minimize()}>
            <MinimizeIcon />
          </button>
          <button className="win-btn" onClick={() => window.hydracast.toggleMaximize()}>
            {maximized ? <RestoreIcon /> : <MaximizeIcon />}
          </button>
          <button className="win-btn close" onClick={() => window.hydracast.close()}>
            <CloseIcon size={15} />
          </button>
        </div>
      </div>

      <div className="body">
        {/* ---------------- rail ---------------- */}
        <div className="rail">
          {(
            [
              ['broadcast', BroadcastIcon, 'Workspace'],
              ['logs', LogsIcon, 'Logs']
            ] as [View, typeof BroadcastIcon, string][]
          ).map(([id, Icon, label]) => (
            <button
              key={id}
              className={`rail-btn ${view === id ? 'active' : ''}`}
              onClick={() => setView(id)}
              title={label}
            >
              {view === id && <motion.span className="rail-indicator" layoutId="rail-indicator" />}
              <Icon size={19} />
              {id === 'broadcast' && unreadChat > 0 && view !== 'broadcast' && (
                <span className="rail-badge">{unreadChat > 99 ? '99+' : unreadChat}</span>
              )}
            </button>
          ))}
          <div className="spacer" />
          <button
            className={`rail-btn ${account?.user ? 'signed-in' : ''} ${account?.sync === 'retrying' ? 'warn' : ''}`}
            onClick={() => setAccountOpen(true)}
            title={
              account?.user
                ? `Signed in as ${account.user.name}${account.sync === 'retrying' ? ' - backup is retrying' : ''}`
                : 'Sign in to your Hydracast account'
            }
          >
            <UserIcon size={19} />
          </button>
          <button
            className="rail-btn"
            onClick={() => {
              setFocusPlatform(null)
              setSettingsOpen(true)
            }}
            title="Settings"
          >
            <SettingsIcon size={19} />
          </button>
        </div>

        {/* ---------------- main ---------------- */}
        <div className="main">
          {/* status bar */}
          <div className="panel statusbar">
            {config.studio.enabled ? (
              <div className="endpoint">
                <div>
                  <div className="endpoint-label">Source</div>
                  <div className="endpoint-value">
                    Built-in studio &middot; {config.studio.width}x{config.studio.height} &middot;{' '}
                    {config.studio.fps} fps &middot; {config.studio.videoBitrate.toLocaleString()} kbps
                  </div>
                </div>
              </div>
            ) : (
              <>
                <div className="endpoint">
                  <div>
                    <div className="endpoint-label">Streamlabs server</div>
                    <div className="endpoint-value">{ingestInfo.ingestUrl}</div>
                  </div>
                  <button
                    className="btn icon sm ghost"
                    onClick={() => copy(ingestInfo.ingestUrl, 'Server URL')}
                    title="Copy server URL"
                  >
                    <CopyIcon />
                  </button>
                </div>

                <div className="endpoint">
                  <div>
                    <div className="endpoint-label">Stream key</div>
                    <div className="endpoint-value">{ingestInfo.streamKey}</div>
                  </div>
                  <button
                    className="btn icon sm ghost"
                    onClick={() => copy(ingestInfo.streamKey, 'Stream key')}
                    title="Copy stream key"
                  >
                    <CopyIcon />
                  </button>
                </div>
              </>
            )}

            <div className="spacer" />

            <div className="stat-group">
              <div className="stat">
                <span className="k">Session</span>
                <span className="v">{fmtDuration(sessionSec)}</span>
              </div>
              <div className="stat">
                <span className="k">Incoming</span>
                <span className="v">{snapshot.ingest.bitrateKbps.toLocaleString()}</span>
              </div>
              <div className="stat">
                <span className="k">Outgoing</span>
                <span className="v">{totalOut.toLocaleString()}</span>
              </div>
              <div className="stat">
                <span className="k">Avg latency</span>
                <span className="v">{avgLatency >= 0 ? `${avgLatency}ms` : '--'}</span>
              </div>
              <div
                className="stat"
                title={
                  viewerTotal >= 0
                    ? 'Concurrent viewers, summed across the destinations reporting one'
                    : 'No live destination is reporting a viewer count'
                }
              >
                <span className="k">
                  <EyeIcon size={11} /> Viewers
                </span>
                <span className="v">{viewerTotal >= 0 ? viewerTotal.toLocaleString() : '--'}</span>
              </div>
              <div className="stat">
                <span className="k">Live</span>
                <span className="v" style={{ color: liveCount ? 'var(--live)' : undefined }}>
                  {liveCount}/{enabledCount}
                </span>
              </div>
            </div>

            <OutputControls state={snapshot.recording} onToast={toast} />

            {snapshot.broadcasting ? (
              <button
                className="btn danger golive"
                onClick={() => {
                  void window.hydracast.stopBroadcast()
                  toast('Broadcast stopped')
                }}
              >
                <StopIcon size={14} />
                End broadcast
              </button>
            ) : (
              <motion.button
                className="btn primary golive"
                whileHover={{ scale: 1.02 }}
                whileTap={{ scale: 0.98 }}
                disabled={enabledCount === 0}
                onClick={() => {
                  void window.hydracast.startBroadcast()
                  toast(`Going live to ${enabledCount} destination${enabledCount === 1 ? '' : 's'}`)
                }}
              >
                <PlayIcon size={14} />
                Go live
              </motion.button>
            )}
          </div>

          <AnimatePresence>
            {staleLogins.length > 0 && (
              <ReconnectBanner
                stale={staleLogins}
                auth={snapshot.auth}
                busy={authBusy}
                onReconnect={(id) => void connectAccount(id)}
                onDismiss={() =>
                  setDismissedStale((prev) => new Set([...prev, ...staleLogins.map((p) => p.id)]))
                }
              />
            )}
          </AnimatePresence>

          {/* views */}
          {view === 'broadcast' && (
            <div className="workspace" ref={workspaceRef}>
              {/* A column earns its space only once something is in it, so a
                  two-column layout has no third. Panels stretched across
                  columns lie above and below the columns they cover. */}
              {!nothingShown && renderGroup(arranged, 'all')}

              {nothingShown && (
                <div className="empty-state" style={{ flex: 1 }}>
                  <AlertIcon size={26} />
                  <div>Every panel is hidden.</div>
                  <button className="btn primary" onClick={() => selectLayout(DEFAULT_LAYOUT_ID)}>
                    Restore the Default layout
                  </button>
                </div>
              )}
            </div>
          )}

          {view === 'logs' && (
            <div className="panel logs">
              <div className="panel-head">
                <LogsIcon size={16} />
                <span className="panel-title">Logs</span>
                <div className="spacer" />
                <button
                  className="btn sm ghost"
                  disabled={!logs.length}
                  onClick={() => copy(logsAsText(logs), `${logs.length} log lines`)}
                  title="Copy every line below to the clipboard"
                >
                  <CopyIcon size={13} />
                  Copy all
                </button>
                <button
                  className="btn sm ghost"
                  disabled={!logs.some((l) => l.level === 'error' || l.level === 'warn')}
                  onClick={() => {
                    const problems = logs.filter((l) => l.level === 'error' || l.level === 'warn')
                    copy(logsAsText(problems), `${problems.length} problem lines`)
                  }}
                  title="Copy only the warnings and errors"
                >
                  <CopyIcon size={13} />
                  Copy errors
                </button>
                <button className="btn sm ghost" onClick={() => setLogs([])}>
                  Clear
                </button>
              </div>
              <div className="log-list">
                {logs.map((l) => (
                  <div
                    key={l.id}
                    className={`log-row ${l.level}`}
                    onDoubleClick={() => copy(l.message, 'Log line')}
                    title="Double-click to copy this line"
                  >
                    <span className="log-time">
                      {new Date(l.timestamp).toLocaleTimeString('en-GB')}
                    </span>
                    <span className="log-scope">{l.scope}</span>
                    <span className="log-msg">{l.message}</span>
                  </div>
                ))}
                {logs.length === 0 && (
                  <div className="chat-empty">Nothing logged yet this session.</div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* ---------------- settings ---------------- */}
      <AnimatePresence>
        {settingsOpen && (
          <SettingsModal
            config={config}
            encoders={encoders}
            ffmpegPath={ffmpegPath}
            focusPlatformId={focusPlatform}
            onClose={() => {
              setSettingsOpen(false)
              setFocusPlatform(null)
            }}
            onSave={(next) => void saveConfig(next)}
            onAddPlatform={(kind) => void addPlatform(kind)}
            onRemovePlatform={(id) => void removePlatform(id)}
            auth={snapshot.auth}
            authBusy={authBusy}
            onConnect={(id, oauth) => void connectAccount(id, oauth)}
            onDisconnect={(id) => void disconnectAccount(id)}
            onRefreshKey={(id) => void refreshStreamKey(id)}
          />
        )}
      </AnimatePresence>

      {/* ---------------- studio source ---------------- */}
      <AnimatePresence>
        {sourceModal && (
          <SourceModal
            key={sourceModal.key}
            studio={editedStudio(config.studio)}
            source={
              sourceModal.target === 'add'
                ? null
                : (activeScene(editedStudio(config.studio)).sources.find(
                    (x) => x.id === sourceModal.target
                  ) ?? null)
            }
            onClose={() => setSourceModal(null)}
            onSubmit={(source) => submitSource(source)}
            onApply={(source) => submitSource(source, true)}
          />
        )}
      </AnimatePresence>

      {/* ---------------- transform, filters, alert studio ---------------- */}
      <AnimatePresence>
        {(() => {
          if (!sourceTool) return null
          const view = editedStudio(config.studio)
          const source = activeScene(view).sources.find((s) => s.id === sourceTool.id)
          if (!source) return null
          const key = `${sourceTool.tool}-${source.id}`
          const common = {
            source,
            onPatch: (change: Partial<SceneSource>) => patchEditedSource(source.id, change),
            onClose: () => setSourceTool(null)
          }
          if (sourceTool.tool === 'transform') return <TransformModal key={key} studio={view} {...common} />
          if (sourceTool.tool === 'filters') return <FiltersModal key={key} {...common} />
          if (sourceTool.tool === 'interact') {
            return <InteractModal key={key} source={source} onClose={common.onClose} />
          }
          return <AlertModal key={key} {...common} />
        })()}
      </AnimatePresence>

      {/* ---------------- import from Streamlabs ---------------- */}
      <AnimatePresence>
        {importOpen && (
          <ImportModal
            studio={config.studio}
            onClose={() => setImportOpen(false)}
            onImported={(next) => {
              updateStudio(next, true)
              setSelection([])
            }}
          />
        )}
      </AnimatePresence>

      {/* ---------------- account login ---------------- */}
      <AnimatePresence>
        {connecting && platforms.some((p) => p.id === connecting) && (
          <ConnectModal
            platform={platforms.find((p) => p.id === connecting)!}
            status={snapshot.auth[connecting]}
            onCancel={() => {
              void window.hydracast.cancelConnect(connecting)
              setConnecting(null)
            }}
            onCopied={(code) => copy(code, 'Code')}
          />
        )}
      </AnimatePresence>

      {/* ---------------- account ---------------- */}
      <AnimatePresence>
        {accountOpen && account && (
          <AccountModal
            account={account}
            onClose={() => setAccountOpen(false)}
            onToast={toast}
            onInstall={(pack, paths) => {
              const view = editedStudio(config.studio)
              // A pack that brings a transition replaces the one in use.
              const next = installPack(view, pack, paths, () => crypto.randomUUID(), true)
              updateStudio(commitEdit(config.studio, next), true)
              const scenes = `${pack.scenes.length} scene${pack.scenes.length === 1 ? '' : 's'}`
              toast(
                next.transition !== view.transition
                  ? `${pack.name} added - ${scenes} and its transition`
                  : `${pack.name} added - ${scenes}`
              )
            }}
            onRestore={(scenes, activeSceneId, name) => {
              const copied = copyScenes(scenes, activeSceneId, () => crypto.randomUUID())
              const next = addCollectionWith(config.studio, crypto.randomUUID(), name, copied.scenes, copied.activeSceneId)
              updateStudio(next, true)
              setSelection([])
              toast(`Restored as the scene collection "${next.collection.name}"`)
            }}
          />
        )}
      </AnimatePresence>

      {/* ---------------- packs ---------------- */}
      <AnimatePresence>
        {packModal && (
          <PackModal
            studio={editedStudio(config.studio)}
            opened={packModal.opened}
            onClose={() => setPackModal(null)}
            onToast={toast}
            onInstalled={(next, pack) => {
              updateStudio(commitEdit(config.studio, next), true)
              setPackModal(null)
              toast(`${pack.name} added - ${pack.scenes.length} scene${pack.scenes.length === 1 ? '' : 's'}`)
            }}
          />
        )}
      </AnimatePresence>

      {/* ---------------- toasts ---------------- */}
      <div className="toasts">
        <AnimatePresence>
          {gameSuggestion && (
            <motion.div
              key={`game-${gameSuggestion.game}`}
              className="toast game-suggestion"
              initial={{ opacity: 0, x: 40, scale: 0.95 }}
              animate={{ opacity: 1, x: 0, scale: 1 }}
              exit={{ opacity: 0, x: 40, scale: 0.95 }}
              transition={{ type: 'spring', stiffness: 380, damping: 30 }}
            >
              <div className="game-suggestion-title">
                <GamepadIcon size={16} />
                Playing {gameSuggestion.game}?
              </div>
              <div className="game-suggestion-text" title={gameSuggestion.window}>
                Set it as the game on {gameSuggestion.destinations.join(' and ') || 'your destinations'}.
              </div>
              <div className="game-suggestion-actions">
                <button className="btn sm ghost" disabled={settingGame} onClick={declineGame}>
                  Not now
                </button>
                <button className="btn sm primary" disabled={settingGame} onClick={() => void acceptGame()}>
                  {settingGame ? 'Setting...' : 'Set game'}
                </button>
              </div>
            </motion.div>
          )}
          {toasts.map((t) => (
            <motion.div
              key={t.id}
              className="toast"
              initial={{ opacity: 0, x: 40, scale: 0.95 }}
              animate={{ opacity: 1, x: 0, scale: 1 }}
              exit={{ opacity: 0, x: 40, scale: 0.95 }}
              transition={{ type: 'spring', stiffness: 380, damping: 30 }}
            >
              <span
                style={{ color: t.kind === 'ok' ? 'var(--ok)' : 'var(--warn)', display: 'grid' }}
              >
                {t.kind === 'ok' ? <CheckIcon size={15} /> : <AlertIcon size={15} />}
              </span>
              {t.text}
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </div>
  )
}
