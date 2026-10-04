/**
 * Invariants for game detection: which windows are worth asking about, which
 * category a name means, and when the popup is - and is not - raised.
 *
 * The cost of getting this wrong is a popup naming the wrong game, or one that
 * keeps coming back, so most of what is checked here is restraint.
 */
import { gameQueries, isIgnoredApp, matchCategory, normalizeGameName, pickGameTarget } from '../src/shared/gamematch'
import type { ForegroundApp, GameSuggestion, GameTarget } from '../src/shared/gamematch'
import type { CategoryOption } from '../src/shared/types'
import { GameDetector } from '../src/main/gamedetect'

let failures = 0
const check = (label: string, pass: boolean, extra = ''): void => {
  if (!pass) failures++
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}${extra ? '   (' + extra + ')' : ''}`)
}

const app = (exe: string, title: string, product = '', description = ''): ForegroundApp => ({
  exe,
  title,
  product,
  description
})
const options = (...names: string[]): CategoryOption[] => names.map((name, i) => ({ id: String(i + 1), name }))

// ---- names -----------------------------------------------------------------
check('trademarks and punctuation do not matter', normalizeGameName('ELDEN RING\u2122') === 'elden ring')
check('nor does (TM) spelled out', normalizeGameName('League of Legends (TM) Client') === 'league of legends client')
check('accents fold', normalizeGameName('Pok\u00e9mon') === 'pokemon')

// ---- what is worth asking about --------------------------------------------
check('a browser is never a game', isIgnoredApp(app('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'Fortnite - YouTube')))
check('nor is a launcher', isIgnoredApp(app('C:\\Program Files (x86)\\Steam\\steam.exe', 'Steam')))
check('nor anything that ships in Windows', isIgnoredApp(app('C:\\Windows\\System32\\mspaint.exe', 'Paint')))
check('a game is', !isIgnoredApp(app('D:\\Games\\ELDEN RING\\Game\\eldenring.exe', 'ELDEN RING\u2122')))
check('an ignored program asks nothing', gameQueries(app('C:\\x\\Discord.exe', 'Discord')).length === 0)

const lol = gameQueries(app('C:\\Riot Games\\League of Legends\\Game\\League of Legends.exe', 'League of Legends (TM) Client', 'League of Legends', 'League of Legends (TM) Client'))
check('version info is asked before the window title', lol[0] === 'League of Legends', lol.join(' | '))
check('the same name is not asked twice', lol.length === 2, lol.join(' | '))
const unreal = gameQueries(app('D:\\g\\Game-Win64-Shipping.exe', 'Palworld  ', 'Unreal Engine', 'BootstrapPackagedGame'))
check('an engine name is not mistaken for the game', unreal.join('|') === 'Palworld', unreal.join(' | '))
const mc = gameQueries(app('C:\\x\\javaw.exe', 'Minecraft 1.21.1 - Singleplayer', 'Java Platform SE binary', 'OpenJDK Platform binary'))
check('a title is also tried without what follows the dash', mc.join('|') === 'Minecraft 1.21.1 - Singleplayer|Minecraft 1.21.1', mc.join(' | '))

// ---- which category --------------------------------------------------------
check('an exact name matches', matchCategory('ELDEN RING\u2122', options('Elden Ring: Nightreign', 'ELDEN RING'))?.option.id === '2')
check('a name that opens with the category matches it', matchCategory('Counter-Strike 2', options('Counter-Strike'))?.option.name === 'Counter-Strike')
check('the longest such category wins', matchCategory('Dark Souls III Deluxe', options('Dark Souls', 'Dark Souls III'))?.option.name === 'Dark Souls III')
check('exact beats a prefix', matchCategory('Dark Souls', options('Dark Souls III', 'Dark Souls'))?.option.name === 'Dark Souls')
check('a category merely containing the name does not match', matchCategory('Souls', options('Dark Souls')) === null)
check('a sequel is not filed under a longer title', matchCategory('Portal', options('Portal 2')) === null)
check('a short category cannot claim a long title', matchCategory('Rust and other notes', options('Rust')) === null)
check('nothing found is no match', matchCategory('Calculator', []) === null)

// ---- when the popup is raised ----------------------------------------------
const catalogue: Record<string, string[]> = {
  'League of Legends': ['League of Legends', 'League of Legends: Wild Rift'],
  'Counter-Strike 2': ['Counter-Strike'],
  Calculator: []
}
const makeHost = () => {
  const state = {
    enabled: true,
    current: null as string | null,
    searches: 0,
    reads: 0,
    offers: [] as GameSuggestion[]
  }
  const detector = new GameDetector({
    enabled: () => state.enabled,
    destinations: () => ['Twitch', 'Kick'],
    search: async (query) => {
      state.searches++
      return options(...(catalogue[query] ?? []))
    },
    currentGame: async () => {
      state.reads++
      return state.current
    },
    suggest: (s) => state.offers.push(s),
    log: () => undefined
  })
  // Reaches past the settle timer: what is under test is the decision.
  const see = (a: ForegroundApp): Promise<void> =>
    (detector as unknown as { consider(a: ForegroundApp, q: string[]): Promise<void> }).consider(a, gameQueries(a))
  return { state, detector, see }
}
const league = app('C:\\Riot\\League of Legends.exe', 'League of Legends (TM) Client', 'League of Legends')
const cs = app('D:\\Steam\\cs2.exe', 'Counter-Strike 2', 'Counter-Strike 2')
const calc = app('C:\\Apps\\calc.exe', 'Calculator', 'Calculator')

void (async () => {
  let { state, detector, see } = makeHost()
  await see(league)
  check('a recognised game is offered', state.offers.length === 1 && state.offers[0].game === 'League of Legends')
  check('the offer names the destinations', state.offers[0].destinations.join(',') === 'Twitch,Kick')
  await see(league)
  check('it is not offered again while the popup is up', state.offers.length === 1)
  check('nor looked up again', state.searches === 1, `${state.searches} searches`)

  detector.decline('League of Legends')
  await see(league)
  check('a game turned down stays turned down', state.offers.length === 1)

  await see(cs)
  check('a different game is offered', state.offers.length === 2 && state.offers[1].game === 'Counter-Strike')
  detector.noteGame('Counter-Strike')
  await see(cs)
  check('a game that was accepted is not offered again', state.offers.length === 2)

  await see(calc)
  await see(calc)
  check('a program with no category is never offered', state.offers.length === 2)
  check('and is only looked up once', state.searches === 3, `${state.searches} searches`)

  ;({ state, detector, see } = makeHost())
  state.current = 'League of Legends'
  await see(league)
  check('a game the channel is already set to is not offered', state.offers.length === 0 && state.reads === 1)
  await see(league)
  check('and the channel is not read again for it', state.reads === 1, `${state.reads} reads`)

  ;({ state, detector, see } = makeHost())
  detector.noteGame('Counter-Strike')
  await see(league)
  await see(cs)
  detector.noteGame('League of Legends')
  await see(cs)
  check('going back to an earlier game offers it again', state.offers.map((o) => o.game).join(',') === 'League of Legends,Counter-Strike', state.offers.map((o) => o.game).join(','))

  ;({ state, detector, see } = makeHost())
  state.enabled = false
  await see(league)
  check('nothing is looked up while the feature is off', state.searches === 0 && state.offers.length === 0)

  // ---- which window a game capture holds ------------------------------------
  const win = (id: string, game: boolean): GameTarget => ({ id, name: id, game })
  check('with nothing held, a recognised game is taken', pickGameTarget(win('lol', true), null) === 'lol')
  check('and so is a window that only fills the screen', pickGameTarget(win('full', false), null) === 'full')
  check('a held game stays held when nothing is found', pickGameTarget(null, 'lol') === 'lol')
  check('and when a browser fills the screen in front of it', pickGameTarget(win('chrome', false), 'lol') === 'lol')
  check('a different recognised game takes over', pickGameTarget(win('cs', true), 'lol') === 'cs')
  check('with nothing found and nothing held there is nothing to capture', pickGameTarget(null, null) === null)

  ;({ state, detector, see } = makeHost())
  check('no game is held before one is recognised', detector.gameWindow() === null)
  await see({ ...league, hwnd: 101 })
  check('a recognised game becomes the window to hold', detector.gameWindow()?.hwnd === 101 && detector.gameWindow()?.game === 'League of Legends')
  await see({ ...calc, hwnd: 202 })
  check('another program coming to the front does not change it', detector.gameWindow()?.hwnd === 101)
  await see({ ...cs, hwnd: 303 })
  check('another game does', detector.gameWindow()?.hwnd === 303 && detector.gameWindow()?.game === 'Counter-Strike')
  detector.forget(101)
  check('an earlier window closing does not disturb it', detector.gameWindow()?.hwnd === 303)
  detector.forget(303)
  check('its own window closing leaves nothing held', detector.gameWindow() === null)
  await see({ ...cs, hwnd: 404 })
  check('the game reopened is picked up again without another lookup', detector.gameWindow()?.hwnd === 404 && state.searches === 3, state.searches + ' searches')

  // The popup can be off while games are still recognised for the capture.
  const quiet = { offers: 0 }
  const silent = new GameDetector({
    enabled: () => false,
    watching: () => true,
    destinations: () => ['Twitch'],
    search: async (query) => options(...(catalogue[query] ?? [])),
    currentGame: async () => null,
    suggest: () => void quiet.offers++,
    log: () => undefined
  })
  await (silent as unknown as { consider(a: ForegroundApp, q: string[]): Promise<void> }).consider({ ...league, hwnd: 505 }, gameQueries(league))
  check('with the popup switched off the game is still held, and nothing is offered', silent.gameWindow()?.hwnd === 505 && quiet.offers === 0)

  console.log(failures ? `\n${failures} FAILED` : '\nALL CHECKS PASSED')
  process.exit(failures ? 1 : 0)
})()
