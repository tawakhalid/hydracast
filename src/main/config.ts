import { app, safeStorage } from 'electron'
import { randomUUID } from 'crypto'
import fs from 'fs'
import path from 'path'
import {
  AppConfig,
  DEFAULT_SETTINGS,
  DEFAULT_VIDEO,
  ensureLayouts,
  Platform,
  PLATFORM_PRESETS,
  PlatformKind
} from '@shared/types'
import { DEFAULT_STUDIO, ensureStudio } from '@shared/studio'
import type { StudioConfig } from '@shared/studio'
import { ensureHotkeys, ensureRecording } from '@shared/recording'
import type { Sealer } from './secrets'
import { fromDisk, toDisk } from './secrets'

let configPath = ''
let cache: AppConfig | null = null
/** Set when sealed secrets could not be opened on this PC and must be entered again. */
let secretsLost = false

/** Windows data protection: only this Windows account on this PC can open what it seals. */
const sealer: Sealer = {
  available: () => safeStorage.isEncryptionAvailable(),
  seal: (text) => safeStorage.encryptString(text),
  unseal: (data) => safeStorage.decryptString(data)
}

function makePlatform(kind: PlatformKind, enabled = false): Platform {
  const preset = PLATFORM_PRESETS.find((p) => p.kind === kind)!
  return {
    id: randomUUID(),
    kind,
    name: preset.name,
    url: preset.url,
    streamKey: '',
    enabled,
    video: { ...DEFAULT_VIDEO, videoBitrate: preset.recommendedBitrate },
    chat: { enabled: true },
    viewers: {}
  }
}

function defaultConfig(): AppConfig {
  return {
    settings: { ...DEFAULT_SETTINGS },
    platforms: [makePlatform('twitch'), makePlatform('youtube')],
    studio: structuredClone(DEFAULT_STUDIO)
  }
}

/**
 * Fills in fields added by newer versions so an old config file never
 * produces `undefined` deep in the relay argument builder.
 *
 * This only ever adds missing fields. Nothing here may rewrite or clear a value
 * the user entered: a migration that edits saved credentials destroys a working
 * setup on load, and the user has no way to tell that it happened.
 */
function migrate(raw: Partial<AppConfig>): AppConfig {
  const base = defaultConfig()
  const settings = ensureLayouts({
    ...base.settings,
    ...(raw.settings ?? {}),
    // Nested, so a config saved before a field existed does not arrive with
    // `overrides` undefined and blow up on the first lookup.
    streamInfo: { ...base.settings.streamInfo, ...(raw.settings?.streamInfo ?? {}) },
    recording: ensureRecording(raw.settings?.recording),
    hotkeys: ensureHotkeys(raw.settings?.hotkeys)
  })
  const platforms = (raw.platforms ?? base.platforms).map((p) => ({
    ...p,
    id: p.id || randomUUID(),
    video: { ...DEFAULT_VIDEO, ...(p.video ?? {}) },
    chat: { ...(p.chat ?? {}), enabled: p.chat?.enabled ?? true },
    viewers: { ...(p.viewers ?? {}) }
  }))
  // A file written before the studio existed belongs to someone already
  // streaming through Streamlabs or OBS, so the studio arrives switched off.
  const studio = ensureStudio(raw.studio, false)
  return { settings, platforms, studio }
}

/**
 * Which graphics card to draw on, read straight from the settings file.
 * Chromium has to be told before the app is ready, which is before the
 * settings proper can be loaded - they need the keychain, which needs the app.
 */
export function earlyRenderGpu(): 'auto' | 'high' | 'low' {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(app.getPath('userData'), 'hydracast.config.json'), 'utf-8'))
    const choice = raw?.settings?.renderGpu
    return choice === 'high' || choice === 'low' ? choice : 'auto'
  } catch {
    return 'auto'
  }
}

export function initConfig(): AppConfig {
  configPath = path.join(app.getPath('userData'), 'hydracast.config.json')
  try {
    if (fs.existsSync(configPath)) {
      const { config, plain, lost } = fromDisk(JSON.parse(fs.readFileSync(configPath, 'utf-8')), sealer)
      cache = migrate(config)
      secretsLost = lost
      // A file from before secrets were sealed is sealed straight away.
      if (plain) persist()
    } else {
      cache = defaultConfig()
      persist()
    }
  } catch {
    // A corrupt file must not stop the app from booting.
    cache = defaultConfig()
  }
  return cache
}

/** Whether stream keys and other secrets had to be dropped because this PC could not open them. */
export const lostSecrets = (): boolean => secretsLost

export function getConfig(): AppConfig {
  if (!cache) return initConfig()
  return cache
}

/**
 * Writes the settings with their secrets sealed. Written beside the real file
 * and then moved over it, so a crash halfway leaves the old file whole rather
 * than a broken one.
 */
function persist(): void {
  if (!cache || !configPath) return
  const temp = `${configPath}.tmp`
  fs.writeFileSync(temp, JSON.stringify(toDisk(cache, sealer), null, 2), 'utf-8')
  fs.renameSync(temp, configPath)
}

export function saveConfig(next: AppConfig): AppConfig {
  cache = migrate(next)
  persist()
  return cache
}

export function updatePlatform(id: string, patch: Partial<Platform>): AppConfig {
  const cfg = getConfig()
  cfg.platforms = cfg.platforms.map((p) => (p.id === id ? { ...p, ...patch, id: p.id } : p))
  return saveConfig(cfg)
}

export function addPlatform(kind: PlatformKind): AppConfig {
  const cfg = getConfig()
  cfg.platforms = [...cfg.platforms, makePlatform(kind)]
  return saveConfig(cfg)
}

export function saveStudio(studio: StudioConfig): AppConfig {
  const cfg = getConfig()
  return saveConfig({ ...cfg, studio })
}

export function removePlatform(id: string): AppConfig {
  const cfg = getConfig()
  cfg.platforms = cfg.platforms.filter((p) => p.id !== id)
  return saveConfig(cfg)
}

export function getConfigPath(): string {
  return configPath
}
