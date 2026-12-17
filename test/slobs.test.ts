/**
 * Importing from Streamlabs Desktop.
 *
 * The collection below is written out by hand in Streamlabs' own shape. What
 * matters most is where things land: a source Streamlabs had cropped and
 * scaled must cover the same part of the canvas in Hydracast, or an imported
 * layout is a layout to be rebuilt.
 */
import {
  applySlobsImport,
  convertSlobs,
  isSlobsCollection,
  obsColor,
  placeContent,
  remapSlobsFiles,
  resolveImportFit,
  slobsSummary
} from '../src/shared/slobs'
import { DEFAULT_STUDIO, ensureStudio } from '../src/shared/studio'

let failures = 0
const check = (label: string, pass: boolean, extra = ''): void => {
  if (!pass) failures++
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}${extra ? '   (' + extra + ')' : ''}`)
}

const item = (id: string, sourceId: string, patch: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  sourceId,
  x: 0,
  y: 0,
  scaleX: 1,
  scaleY: 1,
  visible: true,
  locked: false,
  rotation: 0,
  blendingMode: 0,
  crop: { top: 0, bottom: 0, left: 0, right: 0 },
  sceneNodeType: 'item',
  display: 'horizontal',
  ...patch
})
const folder = (id: string, name: string, childrenIds: string[]): Record<string, unknown> => ({
  id,
  name,
  sceneNodeType: 'folder',
  childrenIds,
  display: 'horizontal'
})
const source = (id: string, type: string, name: string, settings: Record<string, unknown>, more: Record<string, unknown> = {}): Record<string, unknown> => ({
  id,
  type,
  name,
  settings,
  volume: 1,
  muted: false,
  filters: { items: [] },
  propertiesManager: 'default',
  propertiesManagerSettings: {},
  ...more
})

const collection = {
  schemaVersion: 4,
  nodeType: 'RootNode',
  baseResolutions: { horizontal: { baseWidth: 1920, baseHeight: 1080 }, vertical: { baseWidth: 720, baseHeight: 1280 } },
  sources: {
    items: [
      source('game', 'game_capture', 'Game', { capture_mode: 'window', window: 'Elden Ring:ELDENRING:eldenring.exe' }),
      source('overlay', 'ffmpeg_source', 'Overlay', { local_file: 'C:\\sl\\Media\\overlay.webm', is_local_file: true, looping: true, speed_percent: 150 }),
      source('cam', 'dshow_input', 'Camera', { last_resolution: '1280x720', flip_vertically: true }, {
        filters: {
          items: [
            { name: 'Key', type: 'chroma_key_filter_v2', enabled: true, settings: { key_color_type: 'green', similarity: 420, smoothness: 60, spill: 90 } },
            { name: 'LUT', type: 'clut_filter', enabled: true, settings: {} }
          ]
        }
      }),
      source('title', 'text_gdiplus', 'Title', { text: 'Hello', font: { face: 'Oswald', flags: 3, size: 40 }, color: 0xff0080ff, align: 'center', outline: true, outline_size: 4, outline_color: 0xff000000 }),
      source('sub', 'text_gdiplus', 'Last Sub', { text: 'Droge_', font: { face: 'Arial', flags: 0, size: 36 } }, { propertiesManager: 'streamlabels', propertiesManagerSettings: { statname: 'most_recent_subscriber' } }),
      source('alerts', 'browser_source', 'Alert Box', { url: 'https://streamlabs.com/alert-box/v3/TOKEN', width: 800, height: 600 }, { propertiesManager: 'widget', propertiesManagerSettings: { widgetType: 0 } }),
      source('local', 'browser_source', 'Local page', { is_local_file: true, local_file: 'C:\\page.html', url: '' }),
      source('vlc', 'vlc_source', 'Playlist', {}),
      source('desktop', 'wasapi_output_capture', 'Desktop Audio', { device_id: 'default' }, { volume: 0.5 }),
      source('mic', 'wasapi_input_capture', 'Mic', { device_id: 'default' }, {
        muted: true,
        forceMono: true,
        monitoringType: 2,
        syncOffset: { sec: 0, nsec: 120000000 },
        filters: { items: [{ name: 'Gain', type: 'gain_filter', enabled: true, settings: { db: 14.3 } }, { name: 'Gate', type: 'noise_gate_filter', enabled: true, settings: { open_threshold: -30 } }] }
      })
    ]
  },
  scenes: {
    items: [
      {
        id: 'live',
        name: 'Live',
        active: true,
        sceneItems: {
          // Back-most first, each folder after what is in it - as Streamlabs writes them.
          items: [
            item('i-game', 'game'),
            item('i-overlay', 'overlay', { crop: { top: 100, bottom: 80, left: 0, right: 0 } }),
            item('i-sub', 'sub', { x: 240, y: 60, scaleX: 0.5, scaleY: 0.5 }),
            folder('f-inner', 'Labels', ['i-sub']),
            folder('f-outer', 'Overlay', ['i-overlay', 'f-inner']),
            item('i-cam', 'cam', { x: 1400, y: 700, scaleX: 0.5, scaleY: 0.5, crop: { top: 0, bottom: 0, left: 320, right: 320 } }),
            item('i-mic', 'mic'),
            item('i-title', 'title', { x: 100, y: 20, scaleX: 2, scaleY: 2, visible: false, locked: true }),
            item('i-alerts', 'alerts', { x: 560, y: 0 }),
            item('i-local', 'local'),
            item('i-vlc', 'vlc'),
            item('i-vertical', 'overlay', { display: 'vertical' })
          ]
        }
      },
      { id: 'brb', name: 'Be right back', sceneItems: { items: [item('b-overlay', 'overlay', { rotation: 90, x: 500, y: 100 })] } }
    ]
  },
  transitions: {
    transitions: [{ id: 't1', type: 'obs_stinger_transition', duration: 300, settings: { path: 'C:\\sl\\Media\\stinger.webm', tp_type: 0, transition_point: 900, audio_monitoring: 2 } }],
    defaultTransitionId: 't1'
  }
}

let n = 0
const id = (): string => `n${++n}`
const out = convertSlobs(collection, 'My overlay', { nativeWidgets: false }, id)
const live = out.scenes[0]
const by = (name: string) => live.sources.find((s) => s.name === name)!

check('a collection is recognised by its shape', isSlobsCollection(collection) && !isSlobsCollection({ scenes: [] }) && !isSlobsCollection(null))
check('it can be summed up without converting it', JSON.stringify(slobsSummary(collection)) === '{"scenes":2,"sources":10}')
check('the canvas is the horizontal one', out.canvas.width === 1920 && out.canvas.height === 1080)
check('every scene comes over, the active one marked', out.scenes.length === 2 && out.activeSceneId === live.id && live.name === 'Live')
check('the order is kept: back-most first', live.sources[0].name === 'Game' && live.sources[live.sources.length - 1].name === 'Alert Box', live.sources.map((s) => s.name).join())

check('audio is not put in a scene', !live.sources.some((s) => s.name === 'Mic'))
check('what is only on the vertical canvas is left out', live.sources.filter((s) => s.name === 'Overlay' && s.kind === 'media').length === 1)

const overlayFolder = by('Overlay' as never)
const mediaSource = live.sources.find((s) => s.kind === 'media')!
const folderSource = live.sources.find((s) => s.kind === 'folder')!
check('a folder comes over with what is in it', folderSource.name === 'Overlay' && mediaSource.groupId === folderSource.id)
check('a folder inside a folder is folded into the outer one', live.sources.filter((s) => s.kind === 'folder').length === 1 && by('Last Sub').groupId === folderSource.id)
check('and its sources still sit directly behind it', live.sources.indexOf(folderSource) === live.sources.indexOf(by('Last Sub')) + 1)
void overlayFolder

const cam = by('Camera')
check('a camera of known size is placed for good: cropped and scaled', cam.x === 1400 && cam.y === 700 && cam.width === 320 && cam.height === 360 && cam.cropLeft === 0.25 && cam.cropRight === 0.25 && !cam.importFit, JSON.stringify([cam.x, cam.y, cam.width, cam.height, cam.cropLeft]))
check('its flip comes too', cam.flipV === true)
check('a chroma key is translated', cam.filters!.length === 1 && cam.filters![0].kind === 'chroma' && cam.filters![0].similarity === 0.42 && cam.filters![0].keyColor === '#00ff00')
check('a filter with no equivalent is named, once', out.report.skipped.filter((l) => l.includes('LUT')).length === 1)

check('a video of unknown size waits to be placed', !!mediaSource.importFit && mediaSource.importFit.cropTop === 100 && mediaSource.path === 'C:\\sl\\Media\\overlay.webm' && mediaSource.speed === 1.5 && mediaSource.loop === true)
const placed = resolveImportFit(mediaSource, { width: 1920, height: 1080 })
check('and takes its crop and size once the video is open', placed.height === 900 && placed.width === 1920 && Math.abs(placed.cropTop! - 100 / 1080) < 1e-9 && placed.importFit === undefined && placed.stretch === false)
const smaller = resolveImportFit(mediaSource, { width: 1280, height: 720 })
check('a crop is in the content\'s pixels, whatever size it turns out to be', smaller.height === 540 && smaller.width === 1280)

const game = by('Game')
check('a game capture set to one window looks for that window by its title', game.kind === 'game' && game.gameMode === 'window' && game.captureName === 'Elden Ring')

const title = by('Title')
check('text keeps its words, font, weight and alignment', title.kind === 'text' && title.text === 'Hello' && title.fontFamily === 'Oswald' && title.bold === true && title.italic === true && title.align === 'center')
check('a colour is read blue-first, as OBS writes it', title.color === '#ff8000' && obsColor(-1) === '#ffffff' && obsColor(0xff0000ff) === '#ff0000', String(title.color))
check('an outline is a share of the text height', title.outline === 10 && title.outlineColor === '#000000')
check('hidden and locked are kept', title.visible === false && title.locked === true)
check('text has its height and waits for its width', title.height === 96 && title.importFit?.textHeight === 96)
const worded = resolveImportFit(title, { width: 300, height: 100 })
check('which follows its words', worded.width === 288 && worded.height === 96 && worded.importFit === undefined)

const sub = by('Last Sub')
check('a stream label becomes a label of the same kind', sub.kind === 'label' && sub.labelKind === 'subscription' && sub.x === 240 && sub.y === 60)
check('with room for a longer name than it was showing', sub.width > 100 && !sub.importFit)

const alerts = by('Alert Box')
check('a Streamlabs widget stays the page it is by default', alerts.kind === 'browser' && alerts.url === 'https://streamlabs.com/alert-box/v3/TOKEN' && alerts.pageWidth === 800 && alerts.width === 800 && alerts.x === 560)
const native = convertSlobs(collection, 'x', { nativeWidgets: true }, id).scenes[0].sources.find((s) => s.name === 'Alert Box')!
check('or becomes Hydracast\'s own, in the same place', native.kind === 'alert' && native.x === 560 && native.width === 800 && native.height === 600)

check('a page opened from disk is refused', !live.sources.some((s) => s.name === 'Local page') && out.report.skipped.some((l) => l.includes('Local page')))
check('a source with no equivalent is named', out.report.skipped.some((l) => l.includes('VLC source') && l.includes('Playlist')))
check('the report counts what came over', out.report.scenes === 2 && out.report.sources === 7, String(out.report.sources))
check('and says what needs a look', out.report.notes.some((l) => l.includes('Oswald')) && out.report.notes.some((l) => l.includes('default camera')))

const [desktop, mic] = out.channels
check('speakers and microphones become mixer channels', out.channels.length === 2 && desktop.kind === 'output' && desktop.volume === 0.5 && mic.kind === 'input')
check('with their mute, mono, sync offset and monitoring', mic.muted && mic.mono && mic.delayMs === 120 && mic.monitor === 'both')
check('and their gain and gate', mic.boostDb === 14 && mic.gate && mic.gateThreshold === -30)

check('a stinger comes with its video and cut point', out.transition?.kind === 'stinger' && out.transition.cutMs === 900 && out.transition.path === 'C:\\sl\\Media\\stinger.webm')
check('and is heard as well as streamed when Streamlabs had it monitored', out.transition?.monitor === 'both' && out.transition.volume === 1)
check('every file used is listed once', out.files.join('|') === 'C:\\sl\\Media\\overlay.webm|C:\\sl\\Media\\stinger.webm', out.files.join('|'))

const moved = remapSlobsFiles(out, { 'C:\\sl\\Media\\overlay.webm': 'D:\\h\\1-overlay.webm', 'C:\\sl\\Media\\stinger.webm': 'D:\\h\\2-stinger.webm' })
check('copied files are pointed at where they were copied to', moved.scenes[0].sources.find((s) => s.kind === 'media')!.path === 'D:\\h\\1-overlay.webm' && moved.transition!.path === 'D:\\h\\2-stinger.webm')
check('a file that was not copied is left where it was', remapSlobsFiles(out, {}).scenes[0].sources.find((s) => s.kind === 'media')!.path === 'C:\\sl\\Media\\overlay.webm')

// Turned a quarter about its top-left corner at (500,100), a 400x200 picture
// covers x 300-500, y 100-500 - which is where its centre has to end up.
const turned = placeContent({ x: 500, y: 100, scaleX: 1, scaleY: 1, cropLeft: 0, cropTop: 0, cropRight: 0, cropBottom: 0, rotation: 90 }, { width: 400, height: 200 })
check('a turned source is carried round the corner Streamlabs turned it about', turned.x + turned.width / 2 === 400 && turned.y + turned.height / 2 === 300, `${turned.x},${turned.y}`)
check('uneven scaling is a stretch', placeContent({ x: 0, y: 0, scaleX: 2, scaleY: 1, cropLeft: 0, cropTop: 0, cropRight: 0, cropBottom: 0, rotation: 0 }, { width: 100, height: 100 }).stretch === true)

const studio = ensureStudio({ ...DEFAULT_STUDIO, width: 1280, height: 720 }, true)
const applied = applySlobsImport(studio, out, { channels: true, transition: true }, id)
check('an import becomes a scene collection of its own, and is switched to', applied.collection.name === 'My overlay' && applied.scenes.length === 2 && applied.collections.length === 1)
check('what was there before is shelved untouched', applied.collections[0].scenes === studio.scenes)
const fittedCam = applied.scenes[0].sources.find((s) => s.name === 'Camera')!
check('the scenes are fitted to this canvas', fittedCam.x === 933 && fittedCam.width === 213, `${fittedCam.x} ${fittedCam.width}`)
const waiting = applied.scenes[0].sources.find((s) => s.kind === 'media')!
check('a source still waiting for its size is scaled by the same amount when it gets it', Math.abs(waiting.importFit!.scaleX - 2 / 3) < 1e-9 && resolveImportFit(waiting, { width: 1920, height: 1080 }).width === 1280)
check('a channel the mixer already has is not added twice', applied.audio.channels.filter((c) => c.kind === 'output').length === 1 && applied.audio.channels.some((c) => c.kind === 'input'))
check('the transition is taken when asked', applied.transition.kind === 'stinger')
const bare = applySlobsImport(studio, out, { channels: false, transition: false }, id)
check('and left alone when not', bare.transition === studio.transition && bare.audio.channels === studio.audio.channels)
check('a second import of the same name is kept apart', applySlobsImport(applied, out, { channels: false, transition: false }, id).collection.name === 'My overlay 2')

const hostile = convertSlobs({ sources: { items: [null, 5, { id: 1, type: {}, settings: 'x' }, source('t', 'text_gdiplus', 'T', { font: 'no', text: 9, color: 'red' })] }, scenes: { items: [{ id: 's', name: 7, sceneItems: { items: [item('a', 't', { x: 'left', scaleX: null, crop: 4 }), { sourceId: 'missing' }, 3] } }] } }, '', { nativeWidgets: false }, id)
check('a mangled collection is read without falling over', hostile.scenes.length === 1 && hostile.scenes[0].sources.length === 1 && hostile.scenes[0].sources[0].x === 0 && hostile.name === 'Streamlabs')
check('something that is not a collection gives nothing', convertSlobs('nope', 'x', { nativeWidgets: false }, id).scenes.length === 0)

// Application audio, and a game capture that records its game's sound.
const programs = convertSlobs(
  {
    sources: {
      items: [
        source('discord', 'wasapi_process_output_capture', 'Voice chat', { window: 'Discord#3A Friends:Chrome_WidgetWin_1:Discord.exe' }, { volume: 0.4 }),
        source('nothing', 'wasapi_process_output_capture', 'Unset', { window: '' }),
        source('again', 'wasapi_process_output_capture', 'Discord again', { window: 'x:y:discord.exe' }),
        source('fps', 'game_capture', 'Shooter', { capture_mode: 'any_fullscreen', capture_audio: true }, { muted: true }),
        source('quiet', 'game_capture', 'Silent game', { capture_mode: 'any_fullscreen' })
      ]
    },
    scenes: { items: [{ id: 's', name: 'S', active: true, sceneItems: { items: [item('i-fps', 'fps'), item('i-discord', 'discord')] } }] }
  },
  'x',
  { nativeWidgets: false },
  id
)
const voice = programs.channels.find((c) => c.kind === 'app' && c.name === 'Voice chat')
check('an application audio capture becomes a strip for that program', !!voice && voice.deviceId === 'Discord.exe' && voice.volume === 0.4)
check('one with no program chosen is named as skipped', !programs.channels.some((c) => c.name === 'Unset') && programs.report.skipped.some((l) => l.includes('Unset')))
check('and none is left in the scene', !programs.scenes[0].sources.some((s) => s.name === 'Voice chat'))
const heard = programs.channels.filter((c) => c.kind === 'game')
check('a game capture that records its sound becomes one game strip', heard.length === 1 && heard[0].name === 'Shooter audio' && heard[0].muted)
const merged = applySlobsImport(ensureStudio(undefined, true), programs, { channels: true, transition: false }, id).audio.channels
check('the same program twice is put on the mixer once', merged.filter((c) => c.kind === 'app').length === 1)

console.log(failures ? `\n${failures} FAILED` : '\nALL CHECKS PASSED')
process.exit(failures ? 1 : 0)
