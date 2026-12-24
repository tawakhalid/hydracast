import { contextBridge, ipcRenderer } from 'electron'
import type {
  ActivityEvent,
  AppConfig,
  AuthStatus,
  OAuthClientConfig,
  CategoryOption,
  ChatMessage,
  CheckResult,
  LogEntry,
  Platform,
  PlatformKind,
  SendOutcome,
  Snapshot,
  StreamInfo,
  StreamInfoPatch,
  StreamInfoResult
} from '@shared/types'
import type { GameSuggestion } from '@shared/gamematch'
import type { SlobsCollection, SlobsImport, SlobsOptions } from '@shared/slobs'
import type { Pack } from '@shared/pack'
import type { AccountState, LibraryPack, StudioVersion } from '@shared/site'
import type { UpdateState } from '@shared/update'
import type { GameTarget } from '@shared/gamematch'
import type { GpuInfo, IngestServerInfo } from '@shared/types'
import type {
  AudioApp,
  AudioDevice,
  BrowserFrame,
  BrowserInput,
  BrowserSourceOptions,
  CaptureSource,
  DisplayInfo,
  Scene,
  StudioConfig
} from '@shared/studio'

const api = {
  getConfig: (): Promise<AppConfig> => ipcRenderer.invoke('config:get'),
  saveConfig: (config: AppConfig): Promise<AppConfig> => ipcRenderer.invoke('config:save', config),

  updatePlatform: (id: string, patch: Partial<Platform>): Promise<AppConfig> =>
    ipcRenderer.invoke('platform:update', id, patch),
  addPlatform: (kind: PlatformKind): Promise<AppConfig> => ipcRenderer.invoke('platform:add', kind),
  removePlatform: (id: string): Promise<AppConfig> => ipcRenderer.invoke('platform:remove', id),

  testRelay: (platform: Platform): Promise<CheckResult[]> =>
    ipcRenderer.invoke('relay:test', platform),
  startRelay: (id: string): Promise<void> => ipcRenderer.invoke('relay:start', id),
  stopRelay: (id: string): Promise<void> => ipcRenderer.invoke('relay:stop', id),
  startBroadcast: (): Promise<void> => ipcRenderer.invoke('broadcast:start'),
  stopBroadcast: (): Promise<void> => ipcRenderer.invoke('broadcast:stop'),

  /** `oauth` is the YouTube client as typed, which may not be saved yet. */
  connectAccount: (id: string, oauth?: OAuthClientConfig): Promise<Record<string, AuthStatus>> =>
    ipcRenderer.invoke('auth:connect', id, oauth),
  disconnectAccount: (id: string): Promise<AppConfig> => ipcRenderer.invoke('auth:disconnect', id),
  cancelConnect: (id: string): Promise<boolean> => ipcRenderer.invoke('auth:cancel', id),
  refreshStreamKey: (id: string): Promise<AppConfig> => ipcRenderer.invoke('auth:refresh-key', id),
  hasClientId: (): Promise<boolean> => ipcRenderer.invoke('auth:has-client-id'),

  sendChat: (platformIds: string[], text: string): Promise<SendOutcome[]> =>
    ipcRenderer.invoke('chat:send', platformIds, text),

  getStreamInfo: (id: string): Promise<StreamInfo | null> =>
    ipcRenderer.invoke('stream-info:get', id),
  searchCategories: (id: string, query: string): Promise<CategoryOption[]> =>
    ipcRenderer.invoke('stream-info:search', id, query),
  /** Sets a title or a game on every connected destination; absent fields stay. */
  applyStreamInfo: (patch: StreamInfoPatch): Promise<StreamInfoResult[]> =>
    ipcRenderer.invoke('stream-info:apply-all', patch),

  /** A game came to the front that the destinations are not set to. */
  onGameSuggestion: (cb: (suggestion: GameSuggestion) => void): (() => void) => {
    const handler = (_e: unknown, suggestion: GameSuggestion): void => cb(suggestion)
    ipcRenderer.on('game-suggestion', handler)
    return () => ipcRenderer.removeListener('game-suggestion', handler)
  },
  /** Turns a suggestion down, so the same game is not offered again this run. */
  declineGame: (game: string): void => ipcRenderer.send('game:decline', game),

  setStreamInfo: (platformIds: string[], info: StreamInfo): Promise<StreamInfoResult[]> =>
    ipcRenderer.invoke('stream-info:set', platformIds, info),

  getSnapshot: (): Promise<Snapshot> => ipcRenderer.invoke('snapshot:get'),
  getLogs: (): Promise<LogEntry[]> => ipcRenderer.invoke('logs:get'),
  getChatHistory: (): Promise<ChatMessage[]> => ipcRenderer.invoke('chat:history'),
  getActivity: (): Promise<ActivityEvent[]> => ipcRenderer.invoke('activity:history'),
  clearActivity: (): Promise<boolean> => ipcRenderer.invoke('activity:clear'),
  clearChat: (): Promise<boolean> => ipcRenderer.invoke('chat:clear'),
  reconnectChat: (id: string): Promise<boolean> => ipcRenderer.invoke('chat:reconnect', id),

  getIngestInfo: (): Promise<{ ingestUrl: string; streamKey: string; previewUrl: string }> =>
    ipcRenderer.invoke('ingest:info'),
  restartIngest: (): Promise<boolean> => ipcRenderer.invoke('ingest:restart'),

  saveStudio: (studio: StudioConfig): Promise<AppConfig> =>
    ipcRenderer.invoke('studio:save', studio),
  listCaptureSources: (thumbnails: boolean): Promise<CaptureSource[]> =>
    ipcRenderer.invoke('studio:capture-sources', thumbnails),
  pickFiles: (
    of: 'image' | 'media' | 'text' | 'visual' | 'sound',
    multiple: boolean
  ): Promise<string[]> =>
    ipcRenderer.invoke('studio:pick-files', of, multiple),
  readImage: (file: string): Promise<string | null> =>
    ipcRenderer.invoke('studio:read-image', file),
  readText: (file: string): Promise<string | null> => ipcRenderer.invoke('studio:read-text', file),
  mediaUrl: (file: string): Promise<string> => ipcRenderer.invoke('studio:media-url', file),
  /** The window a game capture should follow, if there is one, and whether it was recognised as a game. */
  findGameWindow: (mode: 'auto' | 'fullscreen'): Promise<GameTarget | null> =>
    ipcRenderer.invoke('studio:game-window', mode),
  /** A game capture's window has closed, or could not be captured. */
  gameWindowGone: (id: string): void => ipcRenderer.send('studio:game-gone', id),
  openBrowserSource: (key: string, options: BrowserSourceOptions): Promise<boolean> =>
    ipcRenderer.invoke('studio:browser-open', key, options),
  closeBrowserSource: (key: string): void => ipcRenderer.send('studio:browser-close', key),
  reloadBrowserSource: (key: string): void => ipcRenderer.send('studio:browser-reload', key),
  muteBrowserSource: (key: string, muted: boolean): void =>
    ipcRenderer.send('studio:browser-mute', key, muted),
  onBrowserFrame: (cb: (frame: BrowserFrame) => void): (() => void) => {
    const handler = (_e: unknown, frame: BrowserFrame): void => cb(frame)
    ipcRenderer.on('studio-browser-frame', handler)
    return () => ipcRenderer.removeListener('studio-browser-frame', handler)
  },
  /** Asks where to save, then writes the pack with its files inside. Null if cancelled. */
  exportPack: (
    pack: Pack,
    files: Record<string, string>
  ): Promise<{ file: string; missing: string[]; error: string } | null> =>
    ipcRenderer.invoke('pack:export', pack, files),
  /** Asks for a pack file and reads it. Null if cancelled. */
  openPack: (): Promise<{ ticket?: string; pack?: Pack; bytes?: number; error: string } | null> =>
    ipcRenderer.invoke('pack:open'),
  /** Writes an opened pack's files to disk; answers with where each one went. */
  installPack: (ticket: string): Promise<{ paths: Record<string, string>; error: string }> =>
    ipcRenderer.invoke('pack:install', ticket),
  discardPack: (ticket: string): void => ipcRenderer.send('pack:discard', ticket),

  getAccount: (): Promise<AccountState> => ipcRenderer.invoke('account:state'),
  /** Shows a code and opens the site to confirm it; the state says when it is done. */
  signInAccount: (): Promise<{ error: string }> => ipcRenderer.invoke('account:sign-in'),
  cancelAccountSignIn: (): void => ipcRenderer.send('account:cancel'),
  signOutAccount: (): Promise<void> => ipcRenderer.invoke('account:sign-out'),
  /** Whether this PC sends every change of its scenes to the account. */
  setAutoBackup: (on: boolean): void => ipcRenderer.send('account:auto-backup', on),
  /** Sends the scenes to the account now, as a version of their own. */
  backUpNow: (): void => ipcRenderer.send('account:back-up-now'),
  /** The earlier versions of the scenes the account keeps. */
  getBackups: (): Promise<{ versions: StudioVersion[]; error: string }> => ipcRenderer.invoke('account:versions'),
  /** One earlier version's scenes. */
  getBackup: (id: string): Promise<{ scenes: Scene[]; activeSceneId: string; name: string; error: string }> =>
    ipcRenderer.invoke('account:version', id),
  /** The packs the account owns. */
  getLibrary: (): Promise<{ packs: LibraryPack[]; error: string }> => ipcRenderer.invoke('account:library'),
  /** Fetches an owned pack into the vault; answers with its scenes and where its files are. */
  installLibraryPack: (id: string): Promise<{ pack: Pack | null; paths: Record<string, string>; error: string }> =>
    ipcRenderer.invoke('account:install', id),
  onAccount: (cb: (state: AccountState) => void): (() => void) => {
    const handler = (_e: unknown, state: AccountState): void => cb(state)
    ipcRenderer.on('account-state', handler)
    return () => ipcRenderer.removeListener('account-state', handler)
  },

  /** The PC's output devices, the default one first. */
  listOutputDevices: (): Promise<AudioDevice[]> => ipcRenderer.invoke('studio:output-devices'),
  /** Running programs that could be put on the mixer, those playing sound first. */
  listAudioApps: (): Promise<AudioApp[]> => ipcRenderer.invoke('studio:audio-apps'),
  /**
   * Starts capturing what an output device plays - or one program, by an
   * `app:` or `window:` id; answers with its sample rate.
   */
  openOutputCapture: (deviceId: string): Promise<{ rate: number; error: string }> =>
    ipcRenderer.invoke('studio:output-open', deviceId),
  closeOutputCapture: (deviceId: string): void => ipcRenderer.send('studio:output-close', deviceId),
  /** Stereo float32 frames from a captured output device. */
  onOutputData: (cb: (deviceId: string, data: Uint8Array) => void): (() => void) => {
    const handler = (_e: unknown, deviceId: string, data: Uint8Array): void => cb(deviceId, data)
    ipcRenderer.on('studio-output-data', handler)
    return () => ipcRenderer.removeListener('studio-output-data', handler)
  },
  onOutputEnd: (cb: (deviceId: string, detail: string) => void): (() => void) => {
    const handler = (_e: unknown, deviceId: string, detail: string): void => cb(deviceId, detail)
    ipcRenderer.on('studio-output-end', handler)
    return () => ipcRenderer.removeListener('studio-output-end', handler)
  },
  /** Hands one piece of the studio recording to the encoder. */
  sendStudioChunk: (generation: number, chunk: ArrayBuffer): void =>
    ipcRenderer.send('studio:chunk', generation, chunk),
  restartStudio: (reason?: string): Promise<boolean> =>
    ipcRenderer.invoke('studio:restart', reason),
  studioLog: (level: LogEntry['level'], message: string): void =>
    ipcRenderer.send('studio:log', level, message),

  /** Passes a click, scroll or key press to the page behind a browser source. */
  browserInput: (key: string, event: BrowserInput): void => ipcRenderer.send('studio:browser-input', key, event),

  startRecording: (): Promise<void> => ipcRenderer.invoke('recording:start'),
  stopRecording: (): Promise<void> => ipcRenderer.invoke('recording:stop'),
  startReplay: (): Promise<void> => ipcRenderer.invoke('replay:start'),
  stopReplay: (): Promise<void> => ipcRenderer.invoke('replay:stop'),
  /** Saves what the replay buffer holds. Resolves to the file, or null if it could not. */
  saveReplay: (): Promise<string | null> => ipcRenderer.invoke('replay:save'),
  recordingFolder: (): Promise<string> => ipcRenderer.invoke('recording:folder'),
  pickRecordingFolder: (): Promise<string | null> => ipcRenderer.invoke('recording:pick-folder'),
  /** Shows a recording in Explorer, or opens the recordings folder. */
  revealRecording: (file?: string): void => ipcRenderer.send('recording:reveal', file),
  onRecordingSaved: (cb: (file: string, kind: 'recording' | 'replay') => void): (() => void) => {
    const handler = (_e: unknown, file: string, kind: 'recording' | 'replay'): void => cb(file, kind)
    ipcRenderer.on('recording-saved', handler)
    return () => ipcRenderer.removeListener('recording-saved', handler)
  },
  /** Global hotkeys are let go of while a new one is being typed. */
  suspendHotkeys: (suspended: boolean): void => ipcRenderer.send('hotkeys:suspend', suspended),
  /** A hotkey whose action belongs to the window: a scene, a mixer channel, studio mode. */
  onHotkey: (cb: (action: string) => void): (() => void) => {
    const handler = (_e: unknown, action: string): void => cb(action)
    ipcRenderer.on('hotkey', handler)
    return () => ipcRenderer.removeListener('hotkey', handler)
  },
  listDisplays: (): Promise<DisplayInfo[]> => ipcRenderer.invoke('system:displays'),

  /** The scene collections Streamlabs Desktop has on this PC. */
  listSlobsCollections: (): Promise<SlobsCollection[]> => ipcRenderer.invoke('slobs:list'),
  /** Asks for a collection file by hand - one copied from another PC. */
  pickSlobsCollection: (): Promise<string | null> => ipcRenderer.invoke('slobs:pick'),
  importSlobsCollection: (
    file: string,
    name: string,
    options: SlobsOptions
  ): Promise<{ result: SlobsImport | null; error: string }> => ipcRenderer.invoke('slobs:import', file, name, options),

  detectEncoders: (): Promise<string[]> => ipcRenderer.invoke('system:encoders'),
  getFfmpegPath: (): Promise<string> => ipcRenderer.invoke('system:ffmpeg-path'),
  pickFfmpeg: (): Promise<string | null> => ipcRenderer.invoke('system:pick-ffmpeg'),
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke('system:open-external', url),

  minimize: (): void => ipcRenderer.send('window:minimize'),
  toggleMaximize: (): void => ipcRenderer.send('window:maximize'),
  close: (): void => ipcRenderer.send('window:close'),

  onSnapshot: (cb: (s: Snapshot) => void): (() => void) => {
    const handler = (_e: unknown, s: Snapshot): void => cb(s)
    ipcRenderer.on('snapshot', handler)
    return () => ipcRenderer.removeListener('snapshot', handler)
  },
  onChatMessage: (cb: (m: ChatMessage) => void): (() => void) => {
    const handler = (_e: unknown, m: ChatMessage): void => cb(m)
    ipcRenderer.on('chat-message', handler)
    return () => ipcRenderer.removeListener('chat-message', handler)
  },
  onActivity: (cb: (e: ActivityEvent) => void): (() => void) => {
    const handler = (_e: unknown, event: ActivityEvent): void => cb(event)
    ipcRenderer.on('activity-event', handler)
    return () => ipcRenderer.removeListener('activity-event', handler)
  },
  /** The PC's graphics cards, and which one the studio is being drawn on. */
  getGpus: (): Promise<GpuInfo[]> => ipcRenderer.invoke('system:gpus'),
  /** A platform's servers, each with the time it takes to reach, nearest first. */
  ingestServers: (kind: PlatformKind): Promise<IngestServerInfo[]> =>
    ipcRenderer.invoke('platform:servers', kind),
  /** What is known about a newer version of the app. */
  getUpdate: (): Promise<UpdateState> => ipcRenderer.invoke('update:get'),
  checkUpdate: (): Promise<UpdateState> => ipcRenderer.invoke('update:check'),
  /** Closes the app and installs the waiting update. False when none is waiting, or a broadcast is running. */
  installUpdate: (): Promise<boolean> => ipcRenderer.invoke('update:install'),
  onUpdate: (cb: (state: UpdateState) => void): (() => void) => {
    const handler = (_e: unknown, state: UpdateState): void => cb(state)
    ipcRenderer.on('update', handler)
    return () => ipcRenderer.removeListener('update', handler)
  },
  onLog: (cb: (l: LogEntry) => void): (() => void) => {
    const handler = (_e: unknown, l: LogEntry): void => cb(l)
    ipcRenderer.on('log', handler)
    return () => ipcRenderer.removeListener('log', handler)
  },
  onIngestPublish: (cb: (publishing: boolean) => void): (() => void) => {
    const handler = (_e: unknown, publishing: boolean): void => cb(publishing)
    ipcRenderer.on('ingest-publish', handler)
    return () => ipcRenderer.removeListener('ingest-publish', handler)
  },
  /** A generation above zero means "start recording"; zero means stop. */
  onStudioEncode: (cb: (generation: number) => void): (() => void) => {
    const handler = (_e: unknown, generation: number): void => cb(generation)
    ipcRenderer.on('studio-encode', handler)
    return () => ipcRenderer.removeListener('studio-encode', handler)
  },
  onConfig: (cb: (c: AppConfig) => void): (() => void) => {
    const handler = (_e: unknown, c: AppConfig): void => cb(c)
    ipcRenderer.on('config', handler)
    return () => ipcRenderer.removeListener('config', handler)
  },
  onWindowState: (cb: (s: { maximized: boolean }) => void): (() => void) => {
    const handler = (_e: unknown, s: { maximized: boolean }): void => cb(s)
    ipcRenderer.on('window-state', handler)
    return () => ipcRenderer.removeListener('window-state', handler)
  }
}

export type HydracastApi = typeof api

contextBridge.exposeInMainWorld('hydracast', api)
