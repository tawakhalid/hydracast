import {
  app,
  BrowserWindow,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  net,
  protocol,
  safeStorage,
  screen,
  shell
} from 'electron'
import { randomUUID } from 'crypto'
import fs from 'fs'
import path from 'path'
import type {
  ActivityEvent,
  AppConfig,
  AppSettings,
  ChatMessage,
  LogEntry,
  OAuthClientConfig,
  Platform,
  PlatformKind,
  Snapshot,
  StreamInfo,
  StreamInfoPatch,
  StreamInfoResult
} from '@shared/types'
import { supportsStreamInfo } from '@shared/types'
import type { BrowserInput, BrowserSourceOptions, CaptureSource, DisplayInfo, StudioConfig } from '@shared/studio'
import { Recorder } from './recorder'
import { importSlobsCollection, listSlobsCollections } from './slobs'
import type { SlobsOptions } from '@shared/slobs'
import type { RecorderSetup } from './recorder'
import type { RecordingState } from '@shared/recording'
import {
  addPlatform,
  getConfig,
  earlyRenderGpu,
  initConfig,
  lostSecrets,
  removePlatform,
  saveConfig,
  saveStudio,
  updatePlatform
} from './config'
import { IngestServer } from './ingest'
import { checkDestination } from './diagnose'
import { detectEncoders, RelayManager, resolveFfmpeg } from './relay'
import { ChatManager } from './chat/manager'
import { ViewerCounter } from './viewers'
import { AuthSession } from './auth/session'
import { TWITCH_CLIENT_ID } from './auth/device'
import { ChatSender } from './chat/send'
import { TwitchEventSub } from './eventsub'
import { KickFollows } from './kickfollows'
import { fetchStreamInfo, pushStreamInfo, searchCategories } from './streaminfo'
import { buildFeedArgs, resolveFeedEncoder, StudioFeed } from './studio'
import { BrowserSources, lockDownBrowserSources } from './browsersource'
import { FullscreenWatcher } from './gamewatch'
import { OutputCapture } from './loopback'
import { GameDetector } from './gamedetect'
import { Account } from './account'
import { Vault } from './vault'
import { closeVault, setVaultReader } from './media'
import { readPack, withoutData } from '@shared/pack'
import { DEFAULT_SITE_URL, LICENCE_PUBLIC_KEY } from '@shared/site'
import { checkForUpdate, initUpdater, installUpdate, stopUpdater, updateState } from './updater'
import { listGpus } from './gpus'
import { ingestServers } from './servers'
import { ensureStudio } from '@shared/studio'
import os from 'os'
import { discardPack, installPackFiles, openPack, writePack } from './packs'
import type { OpenedPack } from './packs'
import type { Pack } from '@shared/pack'
import { PACK_EXTENSION } from '@shared/pack'
import { matchCategory } from '@shared/gamematch'
import {
  IMAGE_TYPES,
  MEDIA_SCHEME,
  MEDIA_TYPES,
  mediaUrl,
  readImage,
  readText,
  serveMedia,
  TEXT_TYPES
} from './media'

let mainWindow: BrowserWindow | null = null
let ingest: IngestServer
let relays: RelayManager
let chat: ChatManager
let viewers: ViewerCounter
let auth: AuthSession
let sender: ChatSender
let follows: TwitchEventSub
let kickFollows: KickFollows
let feed: StudioFeed
let browserSources: BrowserSources
let gameWatcher: FullscreenWatcher
let outputCapture: OutputCapture
let gameDetector: GameDetector
let account: Account
let vault: Vault
let recorder: Recorder
/** True while the settings dialog is listening for a key, so pressing it there does not fire it. */
let hotkeysSuspended = false
/** True from the moment the studio is asked to encode until it is told to stop. */
let feedWanted = false
/**
 * Identifies one recording. A restarted encoder needs a recording that starts
 * with a fresh header, so chunks still in flight from the previous one are
 * recognised by their generation and dropped.
 */
let feedGeneration = 0
let feedRestart: NodeJS.Timeout | null = null
/** Unexpected exits since the feed last reached the ingest. */
let feedFailures = 0
/** Non-zero while a start is in flight, so the idle check does not undo it. */
let feedStarting = 0
let tickTimer: NodeJS.Timeout | null = null
let sessionStartedAt: number | null = null
const logs: LogEntry[] = []

function send(channel: string, ...payload: unknown[]): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, ...payload)
  }
}

/**
 * Hands a link to the browser - but only a web or mail link. Anything else (a
 * file, a program, another app's URL scheme) is refused, so nothing shown in
 * the app can be turned into a way to run something on the PC.
 */
function openSafely(url: string): Promise<void> {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return Promise.resolve()
  }
  if (!['https:', 'http:', 'mailto:'].includes(parsed.protocol)) return Promise.resolve()
  return shell.openExternal(parsed.toString())
}

function log(level: LogEntry['level'], scope: string, message: string): void {
  const entry: LogEntry = {
    id: randomUUID(),
    timestamp: Date.now(),
    level,
    scope,
    message
  }
  logs.push(entry)
  if (logs.length > 400) logs.shift()
  send('log', entry)
}

function snapshot(): Snapshot {
  const stats = relays.getStats()
  // Viewer counts follow the relays: a destination that is not live has no
  // audience to report, and polling one would only spend API quota.
  viewers.setLive(new Set(Object.keys(stats).filter((id) => stats[id].status === 'live')))
  return {
    ingest: ingest.getState(),
    relays: stats,
    chatStatus: chat.getStatus(),
    viewers: viewers.getCounts(),
    auth: auth.getStatus(),
    studio: { encoding: feed.running },
    recording: recordingState(),
    broadcasting: relays.isAnyLive(),
    sessionStartedAt
  }
}

function createWindow(): void {
  // Fit the work area so the window is never taller than the display.
  const { width: screenW, height: screenH } = screen.getPrimaryDisplay().workAreaSize
  const width = Math.min(1500, Math.round(screenW * 0.94))
  const height = Math.min(960, Math.round(screenH * 0.94))

  mainWindow = new BrowserWindow({
    width,
    height,
    center: true,
    minWidth: Math.min(1120, width),
    minHeight: Math.min(700, height),
    show: false,
    backgroundColor: '#07080f',
    frame: false,
    titleBarStyle: 'hidden',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      sandbox: false,
      // The studio composites in this window. Chromium would otherwise slow its
      // timers to a crawl the moment the window is minimised or covered, which
      // is exactly where it sits while its owner is in a game.
      backgroundThrottling: false,
      contextIsolation: true,
      nodeIntegration: false
    }
  })

  mainWindow.on('ready-to-show', () => mainWindow?.show())
  // Browser sources and projectors are windows too, so 'window-all-closed'
  // never fires while one is open. Closing the main window is closing the app.
  mainWindow.on('closed', () => {
    mainWindow = null
    if (process.platform !== 'darwin') app.quit()
  })
  mainWindow.on('maximize', () => send('window-state', { maximized: true }))
  mainWindow.on('unmaximize', () => send('window-state', { maximized: false }))

  mainWindow.webContents.setWindowOpenHandler(({ url, frameName }) => {
    // A projector is a blank window the studio fills with its own picture:
    // named "projector:<display id>" for a monitor, or "projector:window".
    const projector = /^projector:(\w+):/.exec(frameName)
    if (url === 'about:blank' && projector) {
      const display = screen.getAllDisplays().find((d) => String(d.id) === projector[1])
      const shared = {
        backgroundColor: '#000000',
        autoHideMenuBar: true,
        title: 'Hydracast projector',
        webPreferences: { backgroundThrottling: false, contextIsolation: true, nodeIntegration: false }
      }
      return {
        action: 'allow',
        overrideBrowserWindowOptions: display
          ? { ...shared, ...display.bounds, frame: false, fullscreen: true }
          : { ...shared, width: 960, height: 540, minWidth: 320, minHeight: 180 }
      }
    }
    openSafely(url)
    return { action: 'deny' }
  })
  // The app's own window only ever shows the app. A link that tries to take it
  // somewhere else opens in the browser instead.
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const home = process.env['ELECTRON_RENDERER_URL']
    if (home && url.startsWith(home)) return
    event.preventDefault()
    void openSafely(url)
  })

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    void mainWindow.loadURL(devUrl)
  } else {
    void mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
  }
}

async function bootServices(): Promise<void> {
  const config = getConfig()
  if (lostSecrets()) {
    log('warn', 'app', 'Stream keys saved on another PC or Windows account cannot be opened here - enter them again')
  }
  if (!safeStorage.isEncryptionAvailable()) {
    log('warn', 'app', 'Windows data protection is not available, so stream keys are saved without encryption')
  }

  ingest = new IngestServer(config.settings)
  relays = new RelayManager(config.settings)
  chat = new ChatManager(config.settings.chatBufferSize)
  viewers = new ViewerCounter()
  auth = new AuthSession()
  sender = new ChatSender(auth)
  // Follows are the one audience event IRC never carries, so they come over
  // EventSub instead - which needs the account that is already connected.
  follows = new TwitchEventSub(async (platformId) => {
    const account = auth.account(platformId)
    if (!account) return null
    const token = await auth.ensureToken(platformId)
    return token ? { token, userId: account.userId, scopes: account.scopes } : null
  })
  // Kick has no equivalent socket, so its follows arrive via the broker.
  kickFollows = new KickFollows(async (platformId) => {
    const account = auth.account(platformId)
    if (!account) return null
    const token = await auth.ensureToken(platformId)
    return token ? { token, scopes: account.scopes } : null
  })

  browserSources = new BrowserSources(
    (frame) => send('studio-browser-frame', frame),
    (level, message) => log(level, 'studio', message)
  )
  lockDownBrowserSources()
  outputCapture = new OutputCapture(
    (deviceId, data) => send('studio-output-data', deviceId, data),
    (deviceId, detail) => send('studio-output-end', deviceId, detail),
    (level, message) => log(level, 'studio', message)
  )
  /** The connected destinations whose category Hydracast can set, Twitch first. */
  const infoPlatforms = (): Platform[] =>
    getConfig()
      .platforms.filter((p) => supportsStreamInfo(p.kind) && auth.account(p.id))
      .sort((a, b) => Number(b.kind === 'twitch') - Number(a.kind === 'twitch'))
  gameDetector = new GameDetector({
    enabled: () => getConfig().settings.suggestGame && infoPlatforms().length > 0,
    // Recognising the game is also what a game capture holds on to, popup or no popup.
    watching: () => infoPlatforms().length > 0,
    destinations: () => infoPlatforms().map((p) => p.name),
    // Twitch's catalogue is the fuller of the two, so it is asked when it is there.
    search: async (query) => {
      const platform = infoPlatforms()[0]
      const token = platform ? await auth.ensureToken(platform.id) : ''
      return platform && token ? searchCategories(platform, token, query) : []
    },
    currentGame: async () => {
      const platform = infoPlatforms()[0]
      const account = platform && auth.account(platform.id)
      const token = platform ? await auth.ensureToken(platform.id) : ''
      if (!platform || !account || !token) return null
      return (await fetchStreamInfo(platform, token, account.userId))?.categoryName || null
    },
    suggest: (suggestion) => send('game-suggestion', suggestion),
    log: (level, message) => log(level, 'studio', message)
  })
  // Accounts connect and disconnect without a config save to hang this on.
  setInterval(() => gameDetector.sync(), 15000)

  // The account: what purchased packs are tied to, and where scenes are backed up.
  const sealed = (): void => {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Windows would not protect the account on this PC')
  }
  account = new Account(
    path.join(app.getPath('userData'), 'account'),
    {
      seal: (text) => (sealed(), safeStorage.encryptString(text)),
      unseal: (data) => safeStorage.decryptString(data)
    },
    (process.env.HYDRACAST_SITE || DEFAULT_SITE_URL).replace(/\/+$/, ''),
    (url, init) => net.fetch(url, init)
  )
  vault = new Vault(
    path.join(app.getPath('userData'), 'vault'),
    {
      seal: (key) => (sealed(), safeStorage.encryptString(key.toString('base64'))),
      unseal: (data) => Buffer.from(safeStorage.decryptString(data), 'base64')
    },
    LICENCE_PUBLIC_KEY,
    () => (account.userId ? { user: account.userId, device: account.deviceId } : null)
  )
  setVaultReader((file) => vault.read(file))

  /** Asks the site again whether this account still owns what is kept here. */
  const renewLicences = async (): Promise<void> => {
    const renewed = await account.renewLicences(vault.packs())
    if (!renewed) return
    for (const [pack, signed] of Object.entries(renewed.licences)) vault.setLicence(pack, signed.licence, signed.signature)
    for (const pack of renewed.revoked) vault.revoke(pack)
    closeVault()
  }
  // Well inside the week a licence lasts, so a PC that is online stays licensed.
  setInterval(() => void renewLicences(), 6 * 60 * 60 * 1000)
  setTimeout(() => void renewLicences(), 20_000)

  account.on('change', (state) => {
    closeVault()
    send('account-state', state)
  })
  account.on('signed-in', () => {
    void (async () => {
      await renewLicences()
      // A PC that has nothing of its own yet takes the account's scenes;
      // otherwise this PC's scenes are what the account is given - if this
      // PC sends its changes at all.
      const local = getConfig().studio
      const untouched = local.scenes.length === 1 && local.scenes[0].sources.length === 0 && !local.draft
      const cloud = untouched ? await account.pullStudio().catch(() => null) : null
      if (cloud) {
        const saved = saveStudio(ensureStudio(cloud.studio as Partial<StudioConfig>, local.enabled))
        applyStudioChange(local, saved.studio)
        send('config', saved)
        log('success', 'studio', 'Your scenes were loaded from your account')
      } else {
        account.queueStudio(local)
      }
    })()
  })
  if (account.signedIn) setTimeout(() => account.queueStudio(getConfig().studio), 10_000)

  recorder = new Recorder(path.join(app.getPath('temp'), 'hydracast'))
  recorder.on('log', (level: LogEntry['level'], message: string) => log(level, 'record', message))
  recorder.on('change', () => {
    // An output that has stopped may have been the last thing needing the stream.
    releaseIdleFeed()
    send('snapshot', snapshot())
  })
  recorder.on('saved', (file: string, kind: 'recording' | 'replay') => send('recording-saved', file, kind))

  gameWatcher = new FullscreenWatcher()
  gameWatcher.on('log', (level: LogEntry['level'], message: string) => log(level, 'studio', message))

  feed = new StudioFeed()
  feed.on('log', (level: LogEntry['level'], message: string) => log(level, 'studio', message))
  feed.on('exit', (expected: boolean) => {
    send('studio-encode', 0)
    if (expected || !feedWanted) return
    feedFailures += 1
    if (feedFailures >= 3) {
      feedWanted = false
      log('error', 'studio', 'The studio encoder keeps failing - check the encoder in Settings')
      return
    }
    feedRestart = setTimeout(() => {
      feedRestart = null
      if (feedWanted) void startStudioFeed()
    }, 2000)
  })

  // Lets the viewer count spend a connected account's token instead of asking
  // the user for app credentials of their own.
  viewers.setTokenProvider(async (platformId) => {
    const account = auth.account(platformId)
    if (!account) return null
    const token = await auth.ensureToken(platformId)
    return token ? { clientId: TWITCH_CLIENT_ID, token, userId: account.userId } : null
  })

  ingest.on('log', (level: LogEntry['level'], message: string) => log(level, 'ingest', message))
  ingest.on('publish-start', () => {
    const state = ingest.getState()
    relays.setSource(ingest.localSourceUrl, state.fps)
    relays.setSourcePublishing(true)
    send('ingest-publish', true)
    feedFailures = 0
    // The studio only encodes because a broadcast asked it to, so its own
    // publish must not be mistaken for an external encoder arriving.
    if (getConfig().settings.autoStartOnIngest && !feedWanted) {
      log('info', 'relay', 'Encoder detected - auto-starting enabled destinations')
      void holdingFeed(startBroadcast)
    }
  })
  ingest.on('publish-stop', () => {
    relays.setSourcePublishing(false)
    send('ingest-publish', false)
  })

  relays.on('log', (level: LogEntry['level'], message: string) => log(level, 'relay', message))
  relays.on('status', () => {
    // Nothing is listening once the last destination has stopped or failed, so
    // the studio stops encoding rather than burning a GPU for no one.
    releaseIdleFeed()
    send('snapshot', snapshot())
  })

  chat.on('message', (message: ChatMessage) => send('chat-message', message))
  chat.on('activity', (event: ActivityEvent) => send('activity-event', event))
  chat.on('unknown-event', (platform: string, name: string) =>
    log('info', 'chat', `${platform}: unmapped event "${name}" - not shown in the activity feed`)
  )
  chat.on('status', () => send('snapshot', snapshot()))

  viewers.on('log', (level: LogEntry['level'], message: string) => log(level, 'viewers', message))

  auth.on('log', (level: LogEntry['level'], message: string) => log(level, 'auth', message))
  auth.on('status', () => {
    send('snapshot', snapshot())
    // A newly connected account is what makes follower alerts possible.
    follows.sync(getConfig().platforms)
    kickFollows.sync(getConfig().platforms)
    gameDetector.sync()
  })

  follows.on('log', (level: LogEntry['level'], message: string) => log(level, 'chat', message))
  // Routed through the manager so follows share the activity history and cap.
  follows.on('activity', (event: ActivityEvent) => chat.addActivity(event))

  kickFollows.on('log', (level: LogEntry['level'], message: string) => log(level, 'chat', message))
  kickFollows.on('activity', (event: ActivityEvent) => chat.addActivity(event))

  // The session fetches these but does not own config; applying them here keeps
  // persistence in one place.
  auth.on('identity', (platformId: string, login: string) => {
    const platform = getConfig().platforms.find((p) => p.id === platformId)
    if (!platform) return
    // Each platform keeps its channel in its own field; writing the Twitch one
    // for every kind left a connected Kick account with its channel unset and a
    // Twitch channel it never had.
    // YouTube's identity is the channel id, which the keyless chat reader finds
    // the live broadcast by.
    const field =
      platform.kind === 'kick'
        ? 'kickChannel'
        : platform.kind === 'youtube'
          ? 'youtubeChannelId'
          : 'twitchChannel'
    if (platform.chat[field] === login) return
    applyPlatform(platformId, {
      chat: { ...platform.chat, [field]: login }
    })
  })
  // Kick supplies the ingest URL as well as the key, and it is per-account.
  auth.on('ingest-url', (platformId: string, url: string) => {
    const platform = getConfig().platforms.find((p) => p.id === platformId)
    if (!platform || platform.url === url) return
    applyPlatform(platformId, { url })
  })
  // A YouTube client typed into Settings is used before it is saved; once it
  // has worked it is kept, since every hourly refresh needs it again.
  auth.on('oauth-client', (platformId: string, oauth: OAuthClientConfig) => {
    const platform = getConfig().platforms.find((p) => p.id === platformId)
    if (!platform) return
    if (platform.oauth?.clientId === oauth.clientId && platform.oauth?.clientSecret === oauth.clientSecret) return
    applyPlatform(platformId, { oauth: { ...oauth } })
  })
  auth.on('stream-key', (platformId: string, streamKey: string) => {
    const platform = getConfig().platforms.find((p) => p.id === platformId)
    if (!platform || platform.streamKey === streamKey) return
    applyPlatform(platformId, { streamKey })
  })

  relays.syncPlatforms(config.platforms)
  viewers.syncPlatforms(config.platforms)
  auth.init(config.platforms)
  relays.setSource(ingest.localSourceUrl, 0)

  try {
    await ingest.start(config.settings)
  } catch (err) {
    log('error', 'ingest', `Failed to bind RTMP port: ${(err as Error).message}`)
  }

  chat.sync(config.platforms)
  follows.sync(config.platforms)
  kickFollows.sync(config.platforms)

  tickTimer = setInterval(() => {
    ingest.poll()
    // Each relay is told how much stream is waiting for it, so one whose
    // connection is too slow rejoins live instead of drifting ever further back.
    for (const p of getConfig().platforms) relays.noteBacklog(p.id, ingest.backlogSeconds(p.id))
    send('snapshot', snapshot())
  }, 1000)
}

/** Applies a platform patch and re-syncs every service that reads platforms. */
function applyPlatform(id: string, patch: Partial<Platform>): void {
  const saved = updatePlatform(id, patch)
  relays.syncPlatforms(saved.platforms)
  viewers.syncPlatforms(saved.platforms)
  auth.syncPlatforms(saved.platforms)
  follows.sync(saved.platforms)
  kickFollows.sync(saved.platforms)
  send('config', saved)
}

/** Starts the studio's encoder, if it is not already running. */
async function startStudioFeed(): Promise<void> {
  feedWanted = true
  if (feed.running) return
  const config = getConfig()
  const encoder = await resolveFeedEncoder(config.settings, config.studio.encoder)
  // Both may have changed while the encoder was being probed.
  if (!feedWanted || feed.running) return

  const { width, height, fps, videoBitrate } = config.studio
  log('info', 'studio', `Encoding ${width}x${height} at ${fps} fps, ${videoBitrate}k (${encoder})`)
  feed.start(
    resolveFfmpeg(config.settings),
    buildFeedArgs(config.studio, encoder, ingest.localSourceUrl)
  )
  feedGeneration += 1
  send('studio-encode', feedGeneration)
}

async function stopStudioFeed(): Promise<void> {
  // Not wanted means a stop has already run or is in flight: ending a
  // broadcast reaches here twice, once directly and once as the last relay
  // goes idle.
  if (!feedWanted) return
  feedWanted = false
  if (feedRestart) clearTimeout(feedRestart)
  feedRestart = null
  send('studio-encode', 0)
  await feed.stop()
  log('info', 'studio', 'Studio encoder stopped')
}

/** Replaces the running encoder with a fresh one fed by a fresh recording. */
async function restartStudioFeed(): Promise<void> {
  if (!feedWanted) return
  if (feedRestart) clearTimeout(feedRestart)
  feedRestart = null
  await feed.stop()
  if (feedWanted) await startStudioFeed()
}

function waitForPublish(timeoutMs: number): Promise<boolean> {
  if (ingest.getState().publishing) return Promise.resolve(true)
  return new Promise((resolve) => {
    const onStart = (): void => {
      clearTimeout(timer)
      resolve(true)
    }
    const timer = setTimeout(() => {
      ingest.off('publish-start', onStart)
      resolve(false)
    }, timeoutMs)
    ingest.once('publish-start', onStart)
  })
}

/**
 * In studio mode, gets the studio publishing before any relay is started.
 *
 * A relay that starts first finds nothing to pull, fails, and waits out a
 * reconnect delay; starting the source first means destinations go live as soon
 * as they are asked to. A no-op when Streamlabs or OBS is the source.
 */
async function bringStudioOnline(): Promise<void> {
  if (!getConfig().studio.enabled) return
  feedFailures = 0
  await startStudioFeed()
  if (!(await waitForPublish(15000))) {
    log('warn', 'studio', 'The studio is slow to start - destinations will connect once it does')
  }
}

/** Stops the studio encoding once no destination, recording or replay buffer wants its output. */
function releaseIdleFeed(): void {
  if (feedWanted && !feedStarting && !relays.isAnyLive() && !recorder.busy) void stopStudioFeed()
}

/* ------------------------------------------------- recording and replay ---*/

function recorderSetup(): RecorderSetup {
  const { settings } = getConfig()
  return {
    ffmpeg: resolveFfmpeg(settings),
    sourceUrl: ingest.localSourceUrl,
    folder: settings.recording.folder.trim() || path.join(app.getPath('videos'), 'Hydracast'),
    format: settings.recording.format,
    replaySeconds: settings.recording.replaySeconds
  }
}

/**
 * Makes sure there is a stream to record. The studio is started for it; with
 * Streamlabs or OBS as the source there is nothing to start, only to wait for.
 */
async function streamForOutput(what: string): Promise<boolean> {
  if (getConfig().studio.enabled) {
    feedFailures = 0
    await startStudioFeed()
    if (!(await waitForPublish(15000))) {
      log('warn', 'record', `The studio is slow to start - ${what} begins once it does`)
    }
    return true
  }
  if (ingest.getState().publishing) return true
  log('warn', 'record', `${what} needs a picture, and nothing is publishing to Hydracast yet`)
  return false
}

/**
 * Asked for but not yet running: the studio takes a moment to come up, and a
 * stop pressed in that moment has to win over the start still in flight.
 */
const outputWanted = { record: false, replay: false }

/** The outputs as the window should show them: on from the moment they are asked for. */
function recordingState(): RecordingState {
  const state = recorder.state
  return {
    ...state,
    recording: state.recording || outputWanted.record,
    replayActive: state.replayActive || outputWanted.replay
  }
}

async function startOutput(which: 'record' | 'replay'): Promise<void> {
  const running = which === 'record' ? recorder.state.recording : recorder.state.replayActive
  if (running || outputWanted[which]) return
  outputWanted[which] = true
  send('snapshot', snapshot())
  await holdingFeed(async () => {
    const ready = await streamForOutput(which === 'record' ? 'recording' : 'the replay buffer')
    if (ready && outputWanted[which]) {
      if (which === 'record') recorder.startRecording(recorderSetup())
      else recorder.startReplay(recorderSetup())
    }
    outputWanted[which] = false
  })
  send('snapshot', snapshot())
}

async function stopOutput(which: 'record' | 'replay'): Promise<void> {
  outputWanted[which] = false
  if (which === 'record') await recorder.stopRecording()
  else await recorder.stopReplay()
  releaseIdleFeed()
  send('snapshot', snapshot())
}

const startRecording = (): Promise<void> => startOutput('record')
const startReplay = (): Promise<void> => startOutput('replay')

/* --------------------------------------------------------------- hotkeys ---*/

/** What a hotkey does. Anything about scenes or the mixer is the window's to do. */
function runHotkey(action: string): void {
  switch (action) {
    case 'live':
      if (relays.isAnyLive()) void stopBroadcast()
      else void holdingFeed(startBroadcast)
      return
    case 'record':
      if (recordingState().recording) void stopOutput('record')
      else void startRecording()
      return
    case 'replay':
      if (recordingState().replayActive) void stopOutput('replay')
      else void startReplay()
      return
    case 'save-replay':
      void recorder.saveReplay()
      return
    default:
      send('hotkey', action)
  }
}

/** Takes the keys in Settings as global shortcuts, replacing whatever was taken before. */
function registerHotkeys(): void {
  globalShortcut.unregisterAll()
  if (hotkeysSuspended) return
  const taken = new Set<string>()
  for (const [action, accelerator] of Object.entries(getConfig().settings.hotkeys)) {
    if (taken.has(accelerator)) continue
    taken.add(accelerator)
    try {
      if (!globalShortcut.register(accelerator, () => runHotkey(action))) {
        log('warn', 'hotkeys', `${accelerator} is in use by another program, so it will not work here`)
      }
    } catch {
      log('warn', 'hotkeys', `${accelerator} is not a key Windows can register`)
    }
  }
}

/**
 * Runs a start sequence without the idle check cutting in half-way: between
 * the studio coming up and the first relay claiming it, nothing is live yet.
 */
async function holdingFeed(start: () => Promise<void>): Promise<void> {
  feedStarting += 1
  try {
    await start()
  } finally {
    feedStarting -= 1
    releaseIdleFeed()
  }
}

/** Reacts to the studio being reconfigured. */
function applyStudioChange(before: StudioConfig, after: StudioConfig): void {
  if (before.enabled && !after.enabled) void stopStudioFeed()
  const encodingChanged =
    before.width !== after.width ||
    before.height !== after.height ||
    before.fps !== after.fps ||
    before.videoBitrate !== after.videoBitrate ||
    before.audioBitrate !== after.audioBitrate ||
    before.encoder !== after.encoder ||
    (before.encoderDevice ?? 0) !== (after.encoderDevice ?? 0)
  if (encodingChanged && feed.running) {
    log('info', 'studio', 'Output settings changed - they apply the next time you go live')
  }
}

async function startBroadcast(): Promise<void> {
  await bringStudioOnline()
  const config = getConfig()
  const state = ingest.getState()
  relays.setSource(ingest.localSourceUrl, state.fps)
  relays.setSourcePublishing(state.publishing)
  if (!state.publishing && !config.studio.enabled) {
    log(
      'warn',
      'relay',
      'No encoder is publishing yet - relays will retry until Streamlabs connects'
    )
  }
  const enabled = config.platforms.filter((p) => p.enabled)
  if (!enabled.length) {
    log('warn', 'relay', 'No destinations are enabled')
    return
  }
  sessionStartedAt = Date.now()
  log('info', 'relay', `Going live to ${enabled.length} destination(s)`)
  await relays.startAll(config.platforms)
  if (config.settings.recording.recordWithStream) recorder.startRecording(recorderSetup())
  if (config.settings.recording.replayWithStream) recorder.startReplay(recorderSetup())
}

async function stopBroadcast(): Promise<void> {
  await relays.stopAll()
  // What was started with the stream ends with it; what was started by hand carries on.
  const { recording } = getConfig().settings
  if (recording.recordWithStream) await recorder.stopRecording()
  if (recording.replayWithStream) await recorder.stopReplay()
  if (!recorder.busy) await stopStudioFeed()
  sessionStartedAt = null
  log('info', 'relay', 'Broadcast stopped')
}

function registerIpc(): void {
  ipcMain.handle('config:get', () => getConfig())

  ipcMain.handle('config:save', async (_e, next: AppConfig) => {
    const previous = getConfig()
    const saved = saveConfig(next)
    relays.setSettings(saved.settings)
    relays.syncPlatforms(saved.platforms)
    viewers.syncPlatforms(saved.platforms)
    auth.syncPlatforms(saved.platforms)
    follows.sync(saved.platforms)
    kickFollows.sync(saved.platforms)
    chat.setBufferSize(saved.settings.chatBufferSize)
    chat.sync(saved.platforms)
    applyStudioChange(previous.studio, saved.studio)
    gameDetector.sync()
    registerHotkeys()

    const portsChanged =
      previous.settings.rtmpPort !== saved.settings.rtmpPort ||
      previous.settings.httpPort !== saved.settings.httpPort ||
      previous.settings.ingestApp !== saved.settings.ingestApp ||
      previous.settings.ingestKey !== saved.settings.ingestKey

    if (portsChanged) {
      log('info', 'ingest', 'Ingest endpoint changed - restarting RTMP server')
      try {
        await ingest.start(saved.settings)
        relays.setSource(ingest.localSourceUrl, 0)
      } catch (err) {
        log('error', 'ingest', `Restart failed: ${(err as Error).message}`)
      }
    }
    return saved
  })

  ipcMain.handle('platform:update', (_e, id: string, patch: Partial<Platform>) => {
    const before = getConfig().platforms.find((p) => p.id === id)
    const saved = updatePlatform(id, patch)
    relays.syncPlatforms(saved.platforms)
    viewers.syncPlatforms(saved.platforms)
    auth.syncPlatforms(saved.platforms)
    follows.sync(saved.platforms)
    kickFollows.sync(saved.platforms)
    const platform = saved.platforms.find((p) => p.id === id)
    // Only rebuild the chat connector when its identity actually changed -
    // toggling a destination or nudging its bitrate must not drop chat.
    const chatChanged =
      !!platform &&
      (JSON.stringify(before?.chat) !== JSON.stringify(platform.chat) ||
        before?.kind !== platform.kind)
    if (platform && chatChanged) chat.reconnect(platform)
    return saved
  })

  ipcMain.handle('platform:add', (_e, kind: PlatformKind) => {
    const saved = addPlatform(kind)
    relays.syncPlatforms(saved.platforms)
    viewers.syncPlatforms(saved.platforms)
    auth.syncPlatforms(saved.platforms)
    follows.sync(saved.platforms)
    kickFollows.sync(saved.platforms)
    return saved
  })

  ipcMain.handle('platform:remove', async (_e, id: string) => {
    await relays.stop(id)
    chat.disconnect(id)
    const saved = removePlatform(id)
    relays.syncPlatforms(saved.platforms)
    viewers.syncPlatforms(saved.platforms)
    auth.syncPlatforms(saved.platforms)
    follows.sync(saved.platforms)
    kickFollows.sync(saved.platforms)
    return saved
  })

  // Takes the platform by value rather than by id so the settings screen can
  // test unsaved edits.
  ipcMain.handle('relay:test', async (_e, platform: Platform) => {
    const checks = await checkDestination(platform)
    for (const c of checks) {
      const level = c.level === 'error' ? 'error' : c.level === 'warn' ? 'warn' : 'info'
      log(level, 'relay', `${platform.name}: ${c.label} - ${c.detail}`)
    }
    return checks
  })

  ipcMain.handle('relay:start', (_e, id: string) =>
    holdingFeed(async () => {
      await bringStudioOnline()
      const state = ingest.getState()
      relays.setSource(ingest.localSourceUrl, state.fps)
      relays.setSourcePublishing(state.publishing)
      await relays.start(id)
    })
  )
  ipcMain.handle('relay:stop', (_e, id: string) => relays.stop(id))
  ipcMain.handle('broadcast:start', () => holdingFeed(startBroadcast))
  ipcMain.handle('broadcast:stop', () => stopBroadcast())

  ipcMain.handle('auth:connect', async (_e, id: string, oauth?: OAuthClientConfig) => {
    await auth.connect(id, oauth)
    return auth.getStatus()
  })
  ipcMain.handle('auth:disconnect', async (_e, id: string) => {
    await auth.disconnect(id)
    return getConfig()
  })
  ipcMain.handle('auth:cancel', (_e, id: string) => {
    auth.cancel(id)
    return true
  })
  ipcMain.handle('auth:refresh-key', async (_e, id: string) => {
    await auth.pullStreamKey(id)
    return getConfig()
  })
  ipcMain.handle('auth:has-client-id', () => !!TWITCH_CLIENT_ID)

  /**
   * Stream title and category.
   *
   * Reads come from the platform rather than from config, because the streamer
   * may have changed either from the platform's own dashboard since Hydracast
   * last looked; showing a stale local copy would invite overwriting it.
   */
  /** Reports what an update did, saying nothing for destinations left alone. */
  const logStreamInfo = (results: StreamInfoResult[], platforms: Platform[]): void => {
    for (const result of results) {
      const platform = platforms.find((p) => p.id === result.platformId)
      if (!platform || result.skipped) continue
      if (result.ok) log('success', 'auth', `${platform.name}: stream info updated`)
      else log('warn', 'auth', `${platform.name}: ${result.detail ?? 'update failed'}`)
    }
  }

  ipcMain.handle('stream-info:get', async (_e, id: string) => {
    const platform = getConfig().platforms.find((p) => p.id === id)
    const account = auth.account(id)
    if (!platform || !account) return null
    const token = await auth.ensureToken(id)
    if (!token) return null
    try {
      return await fetchStreamInfo(platform, token, account.userId)
    } catch (err) {
      log(
        'warn',
        'auth',
        `${platform.name}: could not read stream info - ${(err as Error).message}`
      )
      return null
    }
  })

  ipcMain.handle('stream-info:search', async (_e, id: string, query: string) => {
    const platform = getConfig().platforms.find((p) => p.id === id)
    const account = auth.account(id)
    if (!platform || !account) return []
    const token = await auth.ensureToken(id)
    if (!token) return []
    try {
      return await searchCategories(platform, token, query)
    } catch {
      // A failed lookup is an empty picker, not an error worth a log line per
      // keystroke.
      return []
    }
  })

  /** Applies one title/category to several destinations at once. */
  ipcMain.handle(
    'stream-info:set',
    async (_e, platformIds: string[], info: StreamInfo): Promise<StreamInfoResult[]> => {
      const platforms = getConfig().platforms.filter((p) => platformIds.includes(p.id))
      const results = await Promise.all(
        platforms.map(async (platform) => {
          const account = auth.account(platform.id)
          if (!account) {
            return {
              platformId: platform.id,
              ok: false,
              detail: `Connect your ${platform.name} account first`
            }
          }
          const token = await auth.ensureToken(platform.id)
          if (!token) {
            return { platformId: platform.id, ok: false, detail: 'Session expired - connect again' }
          }
          return pushStreamInfo(platform, token, account.userId, account.scopes, info)
        })
      )
      logStreamInfo(results, platforms)
      return results
    }
  )

  /**
   * Applies a title or a game to every connected destination at once.
   *
   * Separate from `stream-info:set` because the caller here has a game *name*
   * rather than an id, and the two platforms number the same game differently -
   * so the lookup has to happen per destination. Doing that in the main process
   * keeps the renderer from having to fan out a search and an update per
   * platform and then reassemble the outcome.
   */
  ipcMain.handle(
    'stream-info:apply-all',
    async (_e, patch: StreamInfoPatch): Promise<StreamInfoResult[]> => {
      const platforms = getConfig().platforms.filter(
        (p) => supportsStreamInfo(p.kind) && auth.account(p.id)
      )
      if (!platforms.length) return []

      const results = await Promise.all(
        platforms.map(async (platform): Promise<StreamInfoResult> => {
          const account = auth.account(platform.id)
          if (!account) {
            return {
              platformId: platform.id,
              ok: false,
              detail: `Connect your ${platform.name} account first`
            }
          }
          const token = await auth.ensureToken(platform.id)
          if (!token) {
            return { platformId: platform.id, ok: false, detail: 'Session expired - connect again' }
          }

          let categoryId = ''
          let categoryName = ''
          if (patch.game) {
            // The category of that name, else the first match. The alternative
            // is a picker, and a command typed mid-stream is chosen precisely
            // to avoid one.
            const found = await searchCategories(platform, token, patch.game).catch(() => [])
            if (!found.length) {
              return {
                platformId: platform.id,
                ok: false,
                detail: `No ${platform.name} category matching "${patch.game}"`
              }
            }
            const picked = matchCategory(patch.game, found)?.option ?? found[0]
            categoryId = picked.id
            categoryName = picked.name
          }

          return pushStreamInfo(platform, token, account.userId, account.scopes, {
            title: patch.title ?? '',
            categoryId,
            categoryName
          })
        })
      )
      logStreamInfo(results, platforms)
      if (patch.game && results.some((r) => r.ok)) gameDetector.noteGame(patch.game)
      return results
    }
  )

  ipcMain.on('game:decline', (_e, game: string) => gameDetector.decline(game))

  /**
   * Sends one composed message to the destinations the renderer resolved. It
   * passes ids rather than a route so the routing rule lives in one place -
   * parseCompose in the shared types - and is unit tested there.
   */
  ipcMain.handle('chat:send', async (_e, platformIds: string[], text: string) => {
    const platforms = getConfig().platforms.filter((p) => platformIds.includes(p.id))
    const outcomes = await Promise.all(platforms.map((p) => sender.send(p, text)))
    // Sent messages are not echoed locally: they arrive back over the platform's
    // own chat connection a moment later, and adding an echo showed each one twice.
    for (const outcome of outcomes.filter((o) => !o.ok)) {
      const platform = platforms.find((p) => p.id === outcome.platformId)
      if (platform) log('warn', 'chat', `${platform.name}: ${outcome.detail ?? 'send failed'}`)
    }
    return outcomes
  })

  ipcMain.handle('snapshot:get', () => snapshot())
  ipcMain.handle('logs:get', () => logs)
  ipcMain.handle('chat:history', () => chat.getHistory())
  ipcMain.handle('activity:history', () => chat.getActivity())
  ipcMain.handle('activity:clear', () => {
    chat.clearActivity()
    return true
  })
  ipcMain.handle('chat:clear', () => {
    chat.clearHistory()
    return true
  })
  ipcMain.handle('chat:reconnect', (_e, id: string) => {
    const platform = getConfig().platforms.find((p) => p.id === id)
    if (platform) chat.reconnect(platform)
    return true
  })

  ipcMain.handle('ingest:info', () => ({
    ingestUrl: ingest.publicIngestUrl,
    streamKey: getConfig().settings.ingestKey,
    previewUrl: ingest.previewUrl
  }))
  ipcMain.handle('ingest:restart', async () => {
    await ingest.start(getConfig().settings)
    relays.setSource(ingest.localSourceUrl, 0)
    return true
  })

  /* ---------------------------------------------------------- studio ---*/

  ipcMain.handle('studio:save', (_e, next: StudioConfig) => {
    const before = getConfig().studio
    const saved = saveStudio(next)
    applyStudioChange(before, saved.studio)
    // Saved here first, then sent to the account - and sent again until it arrives.
    account.queueStudio(saved.studio)
    return saved
  })

  /* --------------------------------------------------------- account ---*/

  ipcMain.handle('account:state', () => account.state())
  ipcMain.handle('account:sign-in', async () => {
    try {
      const link = await account.startSignIn(os.hostname())
      void openSafely(link.verifyUrl)
      return { error: '' }
    } catch (err) {
      return { error: (err as Error).message }
    }
  })
  ipcMain.on('account:cancel', () => account.cancelSignIn())
  ipcMain.handle('account:sign-out', () => account.signOut())
  ipcMain.on('account:auto-backup', (_e, on: boolean) => account.setAutoBackup(on === true, getConfig().studio))
  ipcMain.on('account:back-up-now', () => account.backUpNow(getConfig().studio))
  ipcMain.handle('account:versions', async () => {
    try {
      return { versions: await account.studioVersions(), error: '' }
    } catch (err) {
      return { versions: [], error: (err as Error).message }
    }
  })
  /** An earlier version's scenes, checked over the way a saved studio is. */
  ipcMain.handle('account:version', async (_e, id: string) => {
    try {
      const studio = ensureStudio((await account.studioVersion(String(id))) as Partial<StudioConfig>, true)
      return { scenes: studio.scenes, activeSceneId: studio.activeSceneId, name: studio.collection.name, error: '' }
    } catch (err) {
      return { scenes: [], activeSceneId: '', name: '', error: (err as Error).message }
    }
  })
  ipcMain.handle('account:library', async () => {
    try {
      return { packs: await account.library(), error: '' }
    } catch (err) {
      return { packs: [], error: (err as Error).message }
    }
  })
  /**
   * Brings a pack from the library onto this PC. Its files go into the vault;
   * the renderer is handed the pack's scenes and what their sources should
   * point at, never the files themselves.
   */
  ipcMain.handle('account:install', async (_e, id: string) => {
    try {
      const delivered = await account.fetchPack(id)
      const pack = readPack(JSON.parse(delivered.text))
      if (typeof pack === 'string') throw new Error(pack)
      const paths = vault.store(id, pack, delivered.licence, delivered.signature)
      closeVault()
      log('success', 'studio', `Added "${pack.name}" from your library`)
      return { pack: withoutData(pack), paths, error: '' }
    } catch (err) {
      return { pack: null, paths: {}, error: (err as Error).message }
    }
  })

  ipcMain.handle(
    'studio:capture-sources',
    async (_e, thumbnails: boolean): Promise<CaptureSource[]> => {
      const sources = await desktopCapturer.getSources({
        types: ['screen', 'window'],
        // The compositor asks without thumbnails every few seconds to find a
        // window that has gone missing; rendering one per window each time
        // would cost far more than the lookup is worth.
        thumbnailSize: thumbnails ? { width: 320, height: 180 } : { width: 0, height: 0 }
      })
      // Hydracast capturing itself is a hall of mirrors nobody asked for.
      const own = mainWindow?.getMediaSourceId()
      return sources
        .filter((s) => s.id !== own)
        .map((s) => {
          const size = s.thumbnail.getSize()
          return {
            id: s.id,
            name: s.name,
            kind: s.id.startsWith('screen') ? 'display' : 'window',
            thumbnail: thumbnails && !s.thumbnail.isEmpty() ? s.thumbnail.toDataURL() : '',
            aspect: size.width > 0 && size.height > 0 ? size.width / size.height : 16 / 9
          }
        })
    }
  )

  ipcMain.handle(
    'studio:pick-files',
    async (
      _e,
      of: 'image' | 'media' | 'text' | 'visual' | 'sound',
      multiple: boolean
    ): Promise<string[]> => {
      const kinds = (prefix: string): string[] =>
        Object.keys(MEDIA_TYPES).filter((ext) => MEDIA_TYPES[ext].startsWith(prefix))
      const filters = {
        image: { name: 'Images', extensions: Object.keys(IMAGE_TYPES) },
        media: { name: 'Video and audio', extensions: Object.keys(MEDIA_TYPES) },
        text: { name: 'Text', extensions: TEXT_TYPES },
        visual: { name: 'Images and video', extensions: [...Object.keys(IMAGE_TYPES), ...kinds('video/')] },
        sound: { name: 'Sound', extensions: kinds('audio/') }
      }
      const result = await dialog.showOpenDialog({
        title: multiple ? 'Select files' : 'Select a file',
        properties: multiple ? ['openFile', 'multiSelections'] : ['openFile'],
        filters: [filters[of] ?? filters.image]
      })
      return result.canceled ? [] : result.filePaths
    }
  )

  // Read here rather than loaded by path: the renderer runs from a dev server
  // or an asar archive and can reach neither an arbitrary file on disk.
  ipcMain.handle('studio:read-image', (_e, file: string) => readImage(file))
  ipcMain.handle('studio:read-text', (_e, file: string) => readText(file))
  ipcMain.handle('studio:media-url', (_e, file: string) => mediaUrl(file))

  /**
   * The window a game capture should follow. In auto mode that is the game
   * recognised by name, whether or not it fills the screen or is in front;
   * failing that, and always in fullscreen mode, whatever covers a monitor.
   */
  ipcMain.handle('studio:game-window', (_e, mode?: string) => {
    const game = mode === 'fullscreen' ? null : gameDetector.gameWindow()
    if (game) return { id: `window:${game.hwnd}:0`, name: game.title, game: true }
    const found = gameWatcher.current()
    return found ? { id: `window:${found.hwnd}:0`, name: found.title, game: false } : null
  })
  ipcMain.on('studio:game-gone', (_e, id: string) => {
    const hwnd = Number(/^window:(\d+):/.exec(String(id))?.[1])
    if (hwnd) gameDetector.forget(hwnd)
  })

  ipcMain.handle('studio:browser-open', (_e, key: string, options: BrowserSourceOptions) => {
    browserSources.open(key, options)
    return true
  })
  ipcMain.on('studio:browser-close', (_e, key: string) => browserSources.close(key))
  ipcMain.on('studio:browser-reload', (_e, key: string) => browserSources.reload(key))
  ipcMain.on('studio:browser-input', (_e, key: string, event: BrowserInput) => {
    if (typeof key === 'string' && event && typeof event === 'object') browserSources.input(key, event)
  })

  /* ----------------------------------------- recording, replay, hotkeys ---*/

  ipcMain.handle('recording:start', () => startRecording())
  ipcMain.handle('recording:stop', () => stopOutput('record'))
  ipcMain.handle('replay:start', () => startReplay())
  ipcMain.handle('replay:stop', () => stopOutput('replay'))
  ipcMain.handle('replay:save', () => recorder.saveReplay())
  ipcMain.handle('recording:folder', () => recorderSetup().folder)
  ipcMain.handle('recording:pick-folder', async () => {
    const result = await dialog.showOpenDialog({
      title: 'Where recordings are saved',
      defaultPath: recorderSetup().folder,
      properties: ['openDirectory', 'createDirectory']
    })
    return result.canceled ? null : result.filePaths[0]
  })
  ipcMain.on('recording:reveal', (_e, file?: string) => {
    // Only ever a file this app wrote, or the folder it writes to.
    const folder = recorderSetup().folder
    if (typeof file === 'string' && path.resolve(file).startsWith(path.resolve(folder)) && fs.existsSync(file)) {
      shell.showItemInFolder(file)
      return
    }
    fs.mkdirSync(folder, { recursive: true })
    void shell.openPath(folder)
  })
  ipcMain.on('hotkeys:suspend', (_e, suspended: boolean) => {
    hotkeysSuspended = !!suspended
    registerHotkeys()
  })
  ipcMain.handle(
    'system:displays',
    (): DisplayInfo[] => {
      const primary = screen.getPrimaryDisplay().id
      return screen.getAllDisplays().map((d, i) => ({
        id: d.id,
        label: d.label || `Display ${i + 1}`,
        width: Math.round(d.size.width * d.scaleFactor),
        height: Math.round(d.size.height * d.scaleFactor),
        primary: d.id === primary
      }))
    }
  )
  ipcMain.on('studio:browser-mute', (_e, key: string, muted: boolean) =>
    browserSources.setMuted(key, muted)
  )

  /* ----------------------------------------------------------- packs ---*/

  ipcMain.handle(
    'pack:export',
    async (
      _e,
      pack: Pack,
      files: Record<string, string>
    ): Promise<{ file: string; missing: string[]; error: string } | null> => {
      const name = pack.name.replace(/[^\w\- ]+/g, '').trim() || 'pack'
      const result = await dialog.showSaveDialog({
        title: 'Export a pack',
        defaultPath: `${name}.${PACK_EXTENSION}`,
        filters: [{ name: 'Hydracast pack', extensions: [PACK_EXTENSION] }]
      })
      if (result.canceled || !result.filePath) return null
      try {
        const { missing } = await writePack(result.filePath, pack, files)
        log('success', 'studio', `Exported "${pack.name}" to ${result.filePath}`)
        return { file: result.filePath, missing, error: '' }
      } catch (err) {
        return { file: '', missing: [], error: (err as Error).message }
      }
    }
  )

  /* ------------------------------------------- importing from Streamlabs ---*/

  ipcMain.handle('slobs:list', () => listSlobsCollections(app.getPath('appData')))
  ipcMain.handle('slobs:pick', async () => {
    const result = await dialog.showOpenDialog({
      title: 'Choose a Streamlabs scene collection',
      defaultPath: path.join(app.getPath('appData'), 'slobs-client', 'SceneCollections'),
      properties: ['openFile'],
      filters: [{ name: 'Streamlabs scene collection', extensions: ['json'] }]
    })
    return result.canceled ? null : (result.filePaths[0] ?? null)
  })
  ipcMain.handle('slobs:import', async (_e, file: string, name: string, options: SlobsOptions) => {
    try {
      // Only ever a collection .json: the path comes from the list above or from the dialog.
      if (typeof file !== 'string' || path.extname(file).toLowerCase() !== '.json') {
        throw new Error('That is not a scene collection file')
      }
      const result = await importSlobsCollection(
        file,
        String(name ?? '').slice(0, 60),
        { nativeWidgets: !!options?.nativeWidgets },
        path.join(app.getPath('userData'), 'imports'),
        randomUUID
      )
      log('success', 'studio', `Read ${result.report.scenes} scenes and ${result.report.sources} sources from Streamlabs`)
      return { result, error: '' }
    } catch (err) {
      return { result: null, error: (err as Error).message }
    }
  })

  ipcMain.handle('pack:open', async (): Promise<(OpenedPack & { error: string }) | { error: string } | null> => {
    const result = await dialog.showOpenDialog({
      title: 'Import a pack',
      properties: ['openFile'],
      filters: [{ name: 'Hydracast pack', extensions: [PACK_EXTENSION] }]
    })
    if (result.canceled || !result.filePaths[0]) return null
    try {
      return { ...(await openPack(result.filePaths[0])), error: '' }
    } catch (err) {
      return { error: (err as Error).message }
    }
  })

  ipcMain.handle('pack:install', async (_e, ticket: string) => {
    try {
      const paths = await installPackFiles(ticket, path.join(app.getPath('userData'), 'packs'))
      return { paths, error: '' }
    } catch (err) {
      return { paths: {}, error: (err as Error).message }
    }
  })
  ipcMain.on('pack:discard', (_e, ticket: string) => discardPack(ticket))

  ipcMain.handle('studio:output-devices', () => outputCapture.list())
  ipcMain.handle('studio:audio-apps', () => outputCapture.listApps())
  // A failure travels back as a value: an error thrown across IPC arrives
  // wrapped in Electron's own preamble, which is no use in a tooltip.
  ipcMain.handle('studio:output-open', (_e, deviceId: string) =>
    outputCapture.open(deviceId).then(
      (rate) => ({ rate, error: '' }),
      (err: Error) => ({ rate: 0, error: err.message })
    )
  )
  ipcMain.on('studio:output-close', (_e, deviceId: string) => outputCapture.close(deviceId))

  ipcMain.on('studio:chunk', (_e, generation: number, chunk: ArrayBuffer) => {
    if (generation === feedGeneration) feed.write(Buffer.from(chunk))
  })

  /**
   * The renderer asks for this when its recorder cannot continue - or when it
   * has just loaded and found a broadcast already running, which leaves the
   * encoder waiting on a recording that no longer exists.
   */
  ipcMain.handle('studio:restart', async (_e, reason?: string) => {
    if (reason) log('warn', 'studio', reason)
    await restartStudioFeed()
    return true
  })

  ipcMain.on('studio:log', (_e, level: LogEntry['level'], message: string) =>
    log(level, 'studio', message)
  )

  ipcMain.handle('system:encoders', () => detectEncoders(getConfig().settings))
  ipcMain.handle('system:gpus', () => listGpus())
  ipcMain.handle('platform:servers', (_e, kind: PlatformKind) => ingestServers(kind))
  ipcMain.handle('system:ffmpeg-path', () => resolveFfmpeg(getConfig().settings))
  ipcMain.handle('system:pick-ffmpeg', async () => {
    const result = await dialog.showOpenDialog({
      title: 'Select ffmpeg executable',
      properties: ['openFile'],
      filters: [{ name: 'Executable', extensions: ['exe'] }]
    })
    return result.canceled ? null : result.filePaths[0]
  })
  ipcMain.handle('system:open-external', (_e, url: string) => openSafely(url))

  ipcMain.handle('update:get', () => updateState())
  ipcMain.handle('update:check', () => checkForUpdate())
  // Restarting ends a broadcast, so it is refused while one is running.
  ipcMain.handle('update:install', () => !snapshot().broadcasting && installUpdate())

  ipcMain.on('window:minimize', () => mainWindow?.minimize())
  ipcMain.on('window:maximize', () => {
    if (!mainWindow) return
    if (mainWindow.isMaximized()) mainWindow.unmaximize()
    else mainWindow.maximize()
  })
  ipcMain.on('window:close', () => mainWindow?.close())
}

// The studio keeps drawing and mixing with the window minimised or hidden
// behind a game. Occlusion tracking would stop its frames, and the autoplay
// policy would hold the audio mixer suspended until the first click.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')
app.commandLine.appendSwitch('disable-renderer-backgrounding')
app.commandLine.appendSwitch('disable-background-timer-throttling')
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')

// Local media files reach the renderer through a scheme of their own. It has
// to be declared before the app is ready, and as CORS-enabled so that video
// frames drawn from it do not taint the studio canvas.
protocol.registerSchemesAsPrivileged([
  {
    scheme: MEDIA_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true }
  }
])

// Which graphics card the studio is drawn on. Chromium decides once, at start.
const renderGpu = earlyRenderGpu()
if (renderGpu === 'high') app.commandLine.appendSwitch('force_high_performance_gpu')
if (renderGpu === 'low') app.commandLine.appendSwitch('force_low_power_gpu')

// A second instance would fight over the RTMP port.
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      createWindow()
      return
    }
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    mainWindow.focus()
  })

  void app.whenReady().then(async () => {
    protocol.handle(MEDIA_SCHEME, serveMedia)
    initConfig()
    registerIpc()
    createWindow()
    await bootServices()
    initUpdater({
      feed: `${DEFAULT_SITE_URL}/updates`,
      log: (level, message) => log(level, 'update', message),
      changed: (state) => send('update', state)
    })
    registerHotkeys()

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })
}

// No page anywhere in the app may embed another with <webview>, which would
// get around every setting the app's own windows are given.
app.on('web-contents-created', (_event, contents) => {
  contents.on('will-attach-webview', (event) => event.preventDefault())
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', async () => {
  if (tickTimer) clearInterval(tickTimer)
  stopUpdater()
  chat?.dispose()
  auth?.dispose()
  viewers?.dispose()
  relays?.dispose()
  feed?.dispose()
  browserSources?.dispose()
  gameWatcher?.stop()
  gameDetector?.stop()
  account?.dispose()
  globalShortcut.unregisterAll()
  recorder?.dispose()
  outputCapture?.stop()
  await ingest?.stop()
})
