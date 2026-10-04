/**
 * Deciding whether the window in front is a game, and which one.
 *
 * Nothing on the PC says "this is a game". What can be asked is whether the
 * platforms have a category by the name the program gives itself - so the
 * names are gathered here, and a category only counts when it matches one of
 * them closely. A wrong suggestion is cheap to dismiss but quickly teaches its
 * owner to ignore the popup, so the match is deliberately strict.
 */
import type { CategoryOption } from './types'

/** The window in front, as the helper reports it. */
export interface ForegroundApp {
  /** The window's handle, when the watcher reported one. */
  hwnd?: number
  /** Full path of the program, or empty when Windows would not say. */
  exe: string
  /** "Product name" and "File description" from the program's version info. */
  product: string
  description: string
  title: string
}

/** A window a game capture could follow. */
export interface GameTarget {
  /** Chromium's capture id for the window. */
  id: string
  name: string
  /** True when it was recognised as a game by name; false when it merely fills the screen. */
  game: boolean
}

/**
 * Which window a game capture in auto mode should be on.
 *
 * A game it is already holding stays held: the streamer tabbing to chat, a
 * browser or Hydracast itself changes nothing. It moves for one reason - a
 * different window recognised as a game. A window that only fills the screen
 * is taken when nothing is held, never in place of something that is.
 */
export function pickGameTarget(found: GameTarget | null, held: string | null): string | null {
  if (found && (found.game || !held)) return found.id
  return held
}

/** What the popup offers. */
export interface GameSuggestion {
  /** The category as the platform spells it. */
  game: string
  /** The window it was recognised from. */
  window: string
  /** Names of the destinations that would be updated. */
  destinations: string[]
}

/**
 * Programs that are never the game: browsers, launchers, chat and the tools a
 * streamer has open. Some share a name with a category, and all of them would
 * otherwise cost a lookup every time they came to the front.
 */
const NOT_GAMES = new Set([
  'explorer', 'chrome', 'msedge', 'firefox', 'brave', 'opera', 'vivaldi', 'arc', 'iexplore',
  'discord', 'discordptb', 'discordcanary', 'slack', 'teams', 'ms-teams', 'zoom', 'skype',
  'telegram', 'whatsapp', 'signal', 'outlook', 'thunderbird',
  'steam', 'steamwebhelper', 'epicgameslauncher', 'battle.net', 'riotclientservices',
  'riotclientux', 'riot client', 'galaxyclient', 'eadesktop', 'ealauncher', 'origin',
  'upc', 'ubisoftconnect', 'xboxpcapp', 'gamebar', 'playnite.desktopapp',
  'obs64', 'obs32', 'streamlabs obs', 'streamlabs desktop', 'hydracast', 'electron',
  'elgato.wavelink', 'wavelink', 'streamdeck', 'voicemeeter', 'nvidia app', 'nvidia share',
  'code', 'devenv', 'notepad', 'notepad++', 'windowsterminal', 'cmd', 'powershell', 'pwsh',
  'conhost', 'taskmgr', 'mmc', 'regedit', 'applicationframehost', 'systemsettings',
  'searchhost', 'shellexperiencehost', 'startmenuexperiencehost', 'lockapp', 'dwm',
  'spotify', 'vlc', 'wmplayer', 'itunes', 'winword', 'excel', 'powerpnt', 'onenote',
  'acrobat', 'acrord32', 'photoshop', 'premiere pro', 'afterfx', 'resolve', 'blender',
  'unity', 'unityhub', 'unrealeditor', '7zfm', 'winrar'
])

/** Version-info names that describe the engine or the vendor, not the game. */
const GENERIC_NAMES = new Set([
  'unreal engine', 'unrealengine', 'bootstrappackagedgame', 'unity', 'unity player', 'unityplayer',
  'electron', 'game', 'launcher', 'client', 'application', 'java platform se binary',
  'openjdk platform binary', 'microsoft windows operating system'
])

/** A name reduced to what two spellings of it have in common. */
export function normalizeGameName(name: string): string {
  return name
    // Before folding: NFKD spells the trademark sign out as the letters "TM".
    .replace(/[\u2122\u00ae\u00a9]/g, ' ')
    .replace(/\((tm|r|c)\)/gi, ' ')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

const baseName = (exe: string): string =>
  (exe.split(/[\\/]/).pop() ?? '').replace(/\.exe$/i, '').toLowerCase()

/** True for a program that is not worth asking the platforms about. */
export function isIgnoredApp(app: ForegroundApp): boolean {
  if (!app.exe && !app.title.trim()) return true
  if (NOT_GAMES.has(baseName(app.exe))) return true
  // Whatever ships inside Windows itself is not a game anyone streams by name.
  return /^[a-z]:\\windows\\/i.test(app.exe)
}

/**
 * The names to look a program up by, most trustworthy first: what its version
 * info calls it, then its window title, whole and without what follows a dash
 * ("Minecraft 1.21 - Singleplayer").
 */
export function gameQueries(app: ForegroundApp): string[] {
  if (isIgnoredApp(app)) return []
  const title = app.title.trim()
  const candidates = [app.product, app.description, title, title.split(/\s[-–—|:]\s/)[0]]
  const seen = new Set<string>()
  const out: string[] = []
  for (const candidate of candidates) {
    const name = candidate.replace(/\((tm|r|c)\)/gi, '').replace(/[\u2122\u00ae\u00a9]/g, '').trim()
    const key = normalizeGameName(name)
    if (key.length < 2 || name.length > 80 || GENERIC_NAMES.has(key) || seen.has(key)) continue
    seen.add(key)
    out.push(name)
  }
  return out.slice(0, 3)
}

/**
 * The category a name refers to, if any of those found does.
 *
 * Exact once normalised, or the name starting with the whole category - which
 * is what lets "Counter-Strike 2" find "Counter-Strike" and "League of Legends
 * (TM) Client" find "League of Legends". The longest such category wins, so
 * "Dark Souls III" is never filed under "Dark Souls". `strength` says how good
 * the match was, for comparing across several names.
 */
export function matchCategory(
  name: string,
  options: CategoryOption[]
): { option: CategoryOption; strength: number } | null {
  const wanted = normalizeGameName(name)
  if (!wanted) return null
  let best: { option: CategoryOption; strength: number } | null = null
  for (const option of options) {
    const category = normalizeGameName(option.name)
    if (!category) continue
    let strength = 0
    if (category === wanted) strength = Infinity
    // A short category would otherwise match any title that opens with a
    // common word: "It Takes Two" must not claim a window called "It ...".
    else if (category.length >= 5 && wanted.startsWith(`${category} `)) strength = category.length
    if (strength > (best?.strength ?? 0)) best = { option, strength }
  }
  return best
}
