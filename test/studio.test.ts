/**
 * Invariants for the studio model: scenes, sources and where they land.
 *
 * Two things here are worth more than they look. The migration must never
 * switch the studio on for someone already streaming through Streamlabs, and
 * capture matching must never put the wrong window on stream - a wrong guess
 * there is a privacy problem, not a cosmetic one.
 */
import {
  activeScene,
  addScene,
  addSource,
  commitEdit,
  containRect,
  DEFAULT_STUDIO,
  dropSource,
  editedStudio,
  ensureStudio,
  fitToCanvas,
  hitTest,
  hugsContent,
  isDraftDirty,
  leaveStudioMode,
  matchCapture,
  moveSource,
  newAudioChannel,
  sameProgram,
  gameWindowId,
  paintedSources,
  patchSource,
  patchSourceEverywhere,
  pushDraft,
  removeScene,
  removeSource,
  renameScene,
  reorderSource,
  rescaleStudio,
  resetDraft,
  resizeBox,
  resourceKey,
  snapMove
} from '../src/shared/studio'
import {
  hugsItsContent,
  isVisual,
  SOURCE_DEFAULTS,
  SOURCE_GROUPS,
  SOURCE_KINDS,
  sourcesInUse
} from '../src/shared/studio'
import { ANIMATION_FIELDS, isSourceComplete, SOURCE_FIELDS } from '../src/shared/sources'
import { animationFrame, channelLevel, channelsOnAir, COMMON_DEFAULTS, ensureTransition, formatAlert, patchChannel } from '../src/shared/studio'
import { buildPack, installPack, readPack, withoutData } from '../src/shared/pack'
import type { CaptureSource, SceneSource, StudioConfig } from '../src/shared/studio'
import {
  alertFor,
  alertTiming,
  applyCrop,
  contentRect,
  copySources,
  cropBox,
  cropOf,
  croppedRect,
  duplicateScene,
  duplicateSource,
  moveScene,
  normalizeAngle,
  orderSource,
  pasteSources,
  rotatePoint,
  rotationTo,
  transformSource
} from '../src/shared/studio'
import {
  addCollection,
  collectionList,
  patchSources,
  removeCollection,
  renameCollection,
  switchCollection
} from '../src/shared/studio'
import { cssFilter, ensureFilters, filterOf, maskRadius, newFilter, scrollOffset } from '../src/shared/filters'

let failures = 0
const check = (label: string, pass: boolean, extra = ''): void => {
  if (!pass) failures++
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}${extra ? '   (' + extra + ')' : ''}`)
}

const source = (id: string, patch: Partial<SceneSource> = {}): SceneSource => ({
  id,
  kind: 'color',
  name: id,
  visible: true,
  locked: false,
  opacity: 1,
  x: 0,
  y: 0,
  width: 100,
  height: 100,
  ...patch
})

const base = (): StudioConfig => structuredClone(DEFAULT_STUDIO)
const sceneId = DEFAULT_STUDIO.activeSceneId

// ---- migration -------------------------------------------------------------
const predates = ensureStudio(undefined, false)
check('a config predating the studio leaves it off', predates.enabled === false)
check('it still gets a scene to work in', predates.scenes.length === 1)
check('a new install gets the studio on', ensureStudio(undefined, true).enabled === true)
check(
  'an explicit choice survives either default',
  ensureStudio({ enabled: true }, false).enabled && !ensureStudio({ enabled: false }, true).enabled
)

const partial = ensureStudio(
  {
    width: 1281,
    height: 721,
    fps: 240,
    scenes: [{ id: 'a', name: 'Mine', sources: [{ id: 'x', kind: 'text' } as SceneSource] }],
    activeSceneId: 'gone'
  },
  true
)
check('odd canvas sizes are made even', partial.width % 2 === 0 && partial.height % 2 === 0, `${partial.width}x${partial.height}`)
check('the frame rate is capped', partial.fps === 60, String(partial.fps))
check('a saved scene survives migration', partial.scenes[0].name === 'Mine')
check('a dangling active scene falls back to a real one', partial.activeSceneId === 'a')
check(
  'a source missing fields is filled, not dropped',
  partial.scenes[0].sources.length === 1 &&
    partial.scenes[0].sources[0].visible === true &&
    partial.scenes[0].sources[0].opacity === 1
)
check(
  'a studio saved without a mixer gets desktop audio and nothing else',
  partial.audio.channels.length === 1 &&
    partial.audio.channels[0].kind === 'output' &&
    partial.audio.channels[0].deviceId === '' &&
    partial.audio.channels[0].volume === 1
)
check(
  'migration is idempotent',
  JSON.stringify(ensureStudio(partial, true)) === JSON.stringify(partial)
)

// ---- scenes ----------------------------------------------------------------
const two = addScene(base(), 'second', 'Scene')
check('a new scene becomes the active one', two.activeSceneId === 'second')
check('a clashing scene name is suffixed', two.scenes[1].name === 'Scene 2', two.scenes[1].name)
check('renaming to its own name is not a clash', renameScene(two, 'second', 'Scene 2').scenes[1].name === 'Scene 2')
check('the last scene cannot be removed', removeScene(base(), sceneId).scenes.length === 1)
const removed = removeScene(two, 'second')
check('removing the active scene activates a neighbour', removed.activeSceneId === sceneId)
check('editing returns a copy', two !== base() && base().scenes.length === 1)

// ---- sources ---------------------------------------------------------------
let studio = addSource(base(), sceneId, source('back'))
studio = addSource(studio, sceneId, source('front', { x: 50, y: 50 }))
check(
  'a new source lands on top',
  activeScene(studio).sources.map((s) => s.id).join(',') === 'back,front'
)
check(
  'sending backward reorders',
  activeScene(reorderSource(studio, sceneId, 'front', -1)).sources.map((s) => s.id).join(',') === 'front,back'
)
check(
  'bringing the top source forward is a no-op',
  activeScene(reorderSource(studio, sceneId, 'front', 1)).sources.map((s) => s.id).join(',') === 'back,front'
)
check(
  'a patch cannot change a source id',
  activeScene(patchSource(studio, sceneId, 'front', { id: 'other', x: 9 } as Partial<SceneSource>))
    .sources[1].id === 'front'
)
check('removing a source leaves the rest', activeScene(removeSource(studio, sceneId, 'back')).sources.length === 1)
check(
  'a duplicate source name is suffixed',
  activeScene(addSource(studio, sceneId, source('dup', { name: 'front' }))).sources[2].name === 'front 2'
)

// ---- hit testing -----------------------------------------------------------
check('the front-most source wins an overlap', hitTest(activeScene(studio), 75, 75)?.id === 'front')
check('a point only the back source covers hits it', hitTest(activeScene(studio), 10, 10)?.id === 'back')
check('empty canvas hits nothing', hitTest(activeScene(studio), 500, 500) === null)
const locked = patchSource(studio, sceneId, 'front', { locked: true })
check('a locked source is clicked through', hitTest(activeScene(locked), 75, 75)?.id === 'back')
const hidden = patchSource(studio, sceneId, 'front', { visible: false })
check('a hidden source is clicked through', hitTest(activeScene(hidden), 75, 75)?.id === 'back')

// ---- geometry --------------------------------------------------------------
const wide = containRect({ x: 0, y: 0, width: 1000, height: 1000 }, 1920, 1080)
check('wide content letterboxes in a square box', Math.round(wide.width) === 1000 && Math.round(wide.height) === 563 && Math.round(wide.y) === 219)
const tall = containRect({ x: 100, y: 0, width: 1000, height: 500 }, 500, 1000)
check('tall content pillarboxes and stays centred', tall.height === 500 && tall.width === 250 && tall.x === 475)
check('unknown content size leaves the box alone', containRect({ x: 1, y: 2, width: 3, height: 4 }, 0, 0).width === 3)

const fit = fitToCanvas(4 / 3, 1920, 1080)
check('a 4:3 source fits a 16:9 canvas by height', fit.height === 1080 && fit.width === 1440 && fit.x === 240)
check('a matching aspect fills the canvas', JSON.stringify(fitToCanvas(16 / 9, 1920, 1080)) === JSON.stringify({ x: 0, y: 0, width: 1920, height: 1080 }))
check('a box of the content shape hugs it', hugsContent({ x: 0, y: 0, width: 1280, height: 720 }, 1920, 1080))
check('a box of another shape does not', !hugsContent({ x: 0, y: 0, width: 1280, height: 1280 }, 1920, 1080))

const start = { x: 100, y: 100, width: 400, height: 200 }
const se = resizeBox(start, 'se', 700, 350, false)
check('dragging a corner freely follows the pointer', se.width === 600 && se.height === 250 && se.x === 100 && se.y === 100)
const nw = resizeBox(start, 'nw', 0, 50, false)
check('the opposite corner stays put', nw.x + nw.width === 500 && nw.y + nw.height === 300 && nw.x === 0 && nw.y === 50)
const kept = resizeBox(start, 'se', 900, 310, true)
check('keeping the aspect scales both axes together', kept.width === 800 && kept.height === 400)
const tiny = resizeBox(start, 'se', 0, 0, false)
check('a box cannot be dragged inside out', tiny.width >= 16 && tiny.height >= 16)

const snapped = snapMove({ x: 5, y: 500, width: 400, height: 200 }, 1920, 1080, 8)
check('a box near the left edge snaps to it', snapped.x === 0 && snapped.y === 500)
const centred = snapMove({ x: 763, y: 0, width: 400, height: 200 }, 1920, 1080, 8)
check('a box near the centre line snaps to it', centred.x === 760, String(centred.x))
const right = snapMove({ x: 1517, y: 876, width: 400, height: 200 }, 1920, 1080, 8)
check('right and bottom edges snap too', right.x === 1520 && right.y === 880)
const free = snapMove({ x: 300, y: 300, width: 400, height: 200 }, 1920, 1080, 8)
check('a box away from every guide is left alone', free.x === 300 && free.y === 300)

const scaled = rescaleStudio(
  addSource({ ...base(), width: 1920, height: 1080 }, sceneId, source('s', { x: 960, y: 540, width: 960, height: 540 })),
  1280,
  720
)
const moved = activeScene(scaled).sources[0]
check('shrinking the canvas scales sources with it', moved.x === 640 && moved.y === 360 && moved.width === 640 && moved.height === 360)
const vertical = rescaleStudio(
  addSource(base(), sceneId, source('s', { x: 0, y: 0, width: 1920, height: 1080 })),
  1080,
  1920
)
const boxed = activeScene(vertical).sources[0]
check(
  'a landscape layout is letterboxed into a vertical canvas, not squashed',
  boxed.width === 1080 && boxed.height === 608 && boxed.y === 656,
  `${boxed.width}x${boxed.height} at ${boxed.y}`
)

// ---- capture matching ------------------------------------------------------
const capture = (id: string, name: string, kind: 'display' | 'window' = 'window'): CaptureSource => ({
  id,
  name,
  kind,
  thumbnail: '',
  aspect: 16 / 9
})
const open = [
  capture('screen:0:0', 'Screen 1', 'display'),
  capture('window:1:0', 'todo.txt - Notepad'),
  capture('window:2:0', 'Inbox - Mail'),
  capture('window:3:0', 'Elden Ring')
]

check(
  'a window is found by id and name',
  matchCapture({ kind: 'window', captureId: 'window:2:0', captureName: 'Inbox - Mail' }, open)?.id === 'window:2:0'
)
check(
  'a restarted window is found by its exact title',
  matchCapture({ kind: 'window', captureId: 'window:99:0', captureName: 'Elden Ring' }, open)?.id === 'window:3:0'
)
check(
  'a changed document title still finds the same application',
  matchCapture({ kind: 'window', captureId: 'window:99:0', captureName: 'notes.txt - Notepad' }, open)?.id === 'window:1:0'
)
check(
  'a recycled id pointing at another application is refused',
  matchCapture({ kind: 'window', captureId: 'window:2:0', captureName: 'Bank - Browser' }, open) === null
)
check(
  'a recycled id is refused for a title with no application part',
  matchCapture({ kind: 'window', captureId: 'window:2:0', captureName: 'Minecraft' }, open) === null
)
check(
  'a window is never matched to a display',
  matchCapture({ kind: 'window', captureId: 'screen:0:0', captureName: 'Screen 1' }, open) === null
)
check(
  'a display is found by id',
  matchCapture({ kind: 'display', captureId: 'screen:0:0', captureName: 'Screen 1' }, open)?.id === 'screen:0:0'
)
check('a closed window matches nothing', matchCapture({ kind: 'window', captureId: 'window:7:0', captureName: 'Gone' }, open) === null)

// ---- shared resources ------------------------------------------------------
check(
  'two sources on one window share a capture',
  resourceKey(source('a', { kind: 'window', captureId: 'w', captureName: 'n' })) ===
    resourceKey(source('b', { kind: 'window', captureId: 'w', captureName: 'n' }))
)
check('a colour needs no capture', resourceKey(source('c')) === null)
check('an image with no file needs none either', resourceKey(source('i', { kind: 'image' })) === null)

// ---- the source catalogue --------------------------------------------------
// The dialog, the defaults and the migration are all driven from these tables,
// so a kind missing from one of them is a source that cannot be added, or one
// that reaches the compositor with a setting undefined.
const kinds = SOURCE_KINDS.map((k) => k.kind)
check('every kind has defaults', kinds.every((k) => SOURCE_DEFAULTS[k] !== undefined))
check('every kind has a settings list', kinds.every((k) => Array.isArray(SOURCE_FIELDS[k])))
check(
  'every kind can be reached from the add dialog',
  kinds.every((k) => SOURCE_GROUPS.some((g) => g.kinds.includes(k))),
  kinds.filter((k) => !SOURCE_GROUPS.some((g) => g.kinds.includes(k))).join(',')
)
check(
  'every setting a kind exposes has a default',
  kinds.every((k) =>
    SOURCE_FIELDS[k].every(
      (f) => f.key === 'captureId' || (SOURCE_DEFAULTS[k] as Record<string, unknown>)[f.key] !== undefined
    )
  ),
  kinds
    .flatMap((k) =>
      SOURCE_FIELDS[k]
        .filter((f) => f.key !== 'captureId' && (SOURCE_DEFAULTS[k] as Record<string, unknown>)[f.key] === undefined)
        .map((f) => `${k}.${f.key}`)
    )
    .join(',')
)

const oldText = ensureStudio(
  { scenes: [{ id: 'a', name: 'A', sources: [{ id: 't', kind: 'text', text: 'Hi', color: '#ff0000' } as SceneSource] }] },
  true
).scenes[0].sources[0]
check('a source saved before a setting existed is topped up', oldText.fontFamily === 'Segoe UI' && oldText.outline === 0)
check('topping up never overwrites what was saved', oldText.color === '#ff0000' && oldText.text === 'Hi')

check('a folder has no box on the canvas', !isVisual('folder') && isVisual('chat'))
check(
  'a folder is clicked through on the stage',
  hitTest({ id: 's', name: 's', sources: [source('f', { kind: 'folder', width: 500, height: 500 })] }, 10, 10) === null
)
check('a capture keeps its shape', hugsItsContent({ kind: 'game' }) && hugsItsContent({ kind: 'browser' }))
check('a chat box is free to be any shape', !hugsItsContent({ kind: 'chat' }) && !hugsItsContent({ kind: 'color' }))
check(
  'text that changes by itself does not re-shape its box',
  hugsItsContent({ kind: 'text' }) && !hugsItsContent({ kind: 'text', fromFile: true }) && !hugsItsContent({ kind: 'label' })
)

check('a game capture in auto mode needs no window chosen', isSourceComplete(source('g', { kind: 'game', gameMode: 'auto' })))
check('a specific-window game capture does', !isSourceComplete(source('g', { kind: 'game', gameMode: 'window' })))
check('a browser source needs a real URL', !isSourceComplete(source('b', { kind: 'browser', url: 'example' })) && isSourceComplete(source('b', { kind: 'browser', url: 'https://example.com/overlay' })))
check('a slide show needs at least one image', !isSourceComplete(source('s', { kind: 'slideshow', paths: [] })))

check(
  'game capture on a specific window shares its capture with a window source',
  resourceKey(source('g', { kind: 'game', gameMode: 'window', captureId: 'w', captureName: 'n' })) ===
    resourceKey(source('w', { kind: 'window', captureId: 'w', captureName: 'n' }))
)
check(
  'two media sources on one file keep separate playheads',
  resourceKey(source('a', { kind: 'media', path: 'f.mp4' })) !== resourceKey(source('b', { kind: 'media', path: 'f.mp4' }))
)
check(
  'changing a volume does not reopen the file',
  resourceKey(source('a', { kind: 'media', path: 'f.mp4', volume: 1 })) === resourceKey(source('a', { kind: 'media', path: 'f.mp4', volume: 0.2 }))
)

// ---- nested scenes ---------------------------------------------------------
let nested = addScene(base(), 'inner', 'Inner')
nested = addSource(nested, 'inner', source('cam', { kind: 'camera' }))
nested = addSource(nested, sceneId, source('nest', { kind: 'scene', sceneId: 'inner' }))
const outer = nested.scenes.find((s) => s.id === sceneId)!
check(
  'a nested scene brings its sources with it',
  sourcesInUse(nested, outer).map((s) => s.id).join(',') === 'nest,cam'
)
// A scene that contains itself, through another, must terminate.
const looped = addSource(nested, 'inner', source('back', { kind: 'scene', sceneId }))
check(
  'scenes nested in a loop are followed once and no further',
  sourcesInUse(looped, looped.scenes.find((s) => s.id === sceneId)!).map((s) => s.id).join(',') === 'nest,cam,back'
)

// ---- the mixer -------------------------------------------------------------
// Audio used to be two fixed channels plus audio sources placed in scenes.
// Whatever was audible then has to be a channel now, and nothing else.
const legacy = ensureStudio(
  {
    audio: {
      desktop: { enabled: true, volume: 0.5, muted: true },
      mic: { enabled: true, volume: 0.8, muted: false, deviceId: 'usb-mic' }
    },
    scenes: [
      {
        id: 'a',
        name: 'A',
        sources: [
          { id: 'x', kind: 'color' },
          { id: 'extra', kind: 'audio-input', name: 'Guest mic', deviceId: 'guest', volume: 0.3 },
          { id: 'same', kind: 'audio-input', name: 'Again', deviceId: 'usb-mic' },
          { id: 'loop', kind: 'audio-output', name: 'PC sound' }
        ]
      }
    ]
  } as unknown as Partial<StudioConfig>,
  true
)
const legacyChannels = legacy.audio.channels
check(
  'the old desktop and microphone channels become mixer channels',
  legacyChannels[0].kind === 'output' && legacyChannels[0].volume === 0.5 && legacyChannels[0].muted &&
    legacyChannels[1].kind === 'input' && legacyChannels[1].deviceId === 'usb-mic' && legacyChannels[1].volume === 0.8
)
check(
  'an audio source placed in a scene moves to the mixer',
  legacyChannels.some((c) => c.kind === 'input' && c.deviceId === 'guest' && c.volume === 0.3 && c.name === 'Guest mic')
)
check(
  'a device already on the mixer is not added a second time',
  legacyChannels.filter((c) => c.kind === 'input' && c.deviceId === 'usb-mic').length === 1 &&
    legacyChannels.filter((c) => c.kind === 'output').length === 1,
  legacyChannels.map((c) => `${c.kind}:${c.deviceId}`).join(',')
)
check(
  'audio sources leave the scene, other sources stay',
  legacy.scenes[0].sources.map((s) => s.id).join(',') === 'x'
)
check(
  'a channel that was off stays off',
  ensureStudio(
    { audio: { desktop: { enabled: false }, mic: { enabled: false } } } as unknown as Partial<StudioConfig>,
    true
  ).audio.channels.length === 0
)
check(
  'an emptied mixer stays empty',
  ensureStudio({ audio: { channels: [] } }, true).audio.channels.length === 0
)
const wild = ensureStudio(
  {
    audio: {
      channels: [
        { id: 'c', kind: 'input', volume: 9, balance: -4, delayMs: 99999, boostDb: 200 },
        { id: 'c', kind: 'output' }
      ] as never
    }
  },
  true
).audio.channels
check(
  'channel settings are held to their ranges',
  wild[0].volume === 1 && wild[0].balance === -1 && wild[0].delayMs === 2000 && wild[0].boostDb === 30
)
check('a channel missing settings is topped up', wild[0].monitor === 'off' && wild[0].gate === false && wild[0].compressorRatio === 4)
check('two channels cannot share an id', wild.length === 1)
check('mixer migration is idempotent', JSON.stringify(ensureStudio(legacy, true)) === JSON.stringify(legacy))
const picked = newAudioChannel('n', 'output', { id: 'dev-1', name: 'Headphones' })
check(
  'a channel remembers its device by name as well as id',
  picked.name === 'Headphones' && picked.deviceId === 'dev-1' && picked.deviceName === 'Headphones'
)
check(
  'the default device is named for what it is',
  newAudioChannel('n', 'input', { id: '', name: '' }).name === 'Microphone'
)

// ---- folders and drag to reorder -------------------------------------------
// The list is front-most first; `sources` is the reverse of it.
const order = (s: StudioConfig): string =>
  [...activeScene(s).sources].reverse().map((x) => (x.groupId ? `${x.id}@${x.groupId}` : x.id)).join(' ')
let tree = base()
for (const id of ['d', 'c', 'b', 'a']) tree = addSource(tree, sceneId, source(id))
tree = addSource(tree, sceneId, source('F', { kind: 'folder' }))
check('rows start front-most first', order(tree) === 'F a b c d', order(tree))

tree = dropSource(tree, sceneId, 'b', 'F', 'into')
check('dropping on a folder puts the source in it', order(tree) === 'F b@F a c d', order(tree))
tree = dropSource(tree, sceneId, 'c', 'b', 'below')
check('dropping behind a folder\'s last source stays in the folder', order(tree) === 'F b@F c@F a d', order(tree))
tree = dropSource(tree, sceneId, 'a', 'F', 'into')
check('a source dropped on a folder lands at its front', order(tree) === 'F a@F b@F c@F d', order(tree))
check(
  'dropping above a loose source takes it out of the folder',
  order(dropSource(tree, sceneId, 'b', 'd', 'above')) === 'F a@F c@F b d',
  order(dropSource(tree, sceneId, 'b', 'd', 'above'))
)
check(
  'dropping behind a folder means behind everything in it',
  order(dropSource(tree, sceneId, 'a', 'F', 'below')) === 'F b@F c@F a d',
  order(dropSource(tree, sceneId, 'a', 'F', 'below'))
)
check(
  'dragging to the end of the list sends a source to the very back',
  order(moveSource(tree, sceneId, 'a', null, null)) === 'F b@F c@F d a'
)
check(
  'a folder is dragged with everything in it',
  order(dropSource(tree, sceneId, 'F', 'd', 'below')) === 'd F a@F b@F c@F',
  order(dropSource(tree, sceneId, 'F', 'd', 'below'))
)
check('dropping a source on itself changes nothing', dropSource(tree, sceneId, 'a', 'a', 'above') === tree)
check(
  'a drop that changes nothing keeps the same scene',
  activeScene(dropSource(tree, sceneId, 'a', 'b', 'above')) === activeScene(tree)
)

let twoFolders = addSource(tree, sceneId, source('G', { kind: 'folder' }))
twoFolders = dropSource(twoFolders, sceneId, 'G', 'b', 'above')
check(
  'a folder cannot be put inside another',
  activeScene(twoFolders).sources.find((s) => s.id === 'G')!.groupId === undefined &&
    order(twoFolders) === 'F a@F b@F c@F G d',
  order(twoFolders)
)

check(
  'arrows move a source among its folder\'s sources only',
  order(reorderSource(tree, sceneId, 'b', 1)) === 'F b@F a@F c@F d' &&
    order(reorderSource(tree, sceneId, 'a', 1)) === order(tree)
)
check(
  'arrows move a folder past a loose source as one block',
  order(reorderSource(tree, sceneId, 'F', -1)) === 'd F a@F b@F c@F',
  order(reorderSource(tree, sceneId, 'F', -1))
)
check(
  'removing a folder leaves its sources in the scene',
  order(removeSource(tree, sceneId, 'F')) === 'a b c d',
  order(removeSource(tree, sceneId, 'F'))
)

const paintedIds = (s: StudioConfig): string => paintedSources(activeScene(s)).filter((x) => x.visible).map((x) => x.id).join(',')
check('folders themselves are never painted', paintedIds(tree) === 'd,c,b,a', paintedIds(tree))
check('hiding a folder hides everything in it', paintedIds(patchSource(tree, sceneId, 'F', { visible: false })) === 'd')
const lockedFolder = patchSource(tree, sceneId, 'F', { locked: true })
check(
  'locking a folder locks everything in it',
  paintedSources(activeScene(lockedFolder)).filter((s) => s.locked).map((s) => s.id).join(',') === 'c,b,a'
)
check(
  'a source that points at a missing folder is loose again after loading',
  ensureStudio(
    { scenes: [{ id: 'a', name: 'A', sources: [source('lost', { groupId: 'nowhere' })] }] },
    true
  ).scenes[0].sources[0].groupId === undefined
)
check(
  'folders survive a save and load',
  order(ensureStudio(JSON.parse(JSON.stringify(tree)), true)) === order(tree)
)

// ---- studio mode -----------------------------------------------------------
// The one promise: nothing arranged in studio mode reaches the audience until
// it is pushed.
let live = addSource(base(), sceneId, source('cam'))
check('live mode has no draft and nothing unpushed', live.draft === null && !isDraftDirty(live))
check('in live mode an edit is on air at once', commitEdit(live, patchSource(editedStudio(live), sceneId, 'cam', { x: 5 })).scenes[0].sources[0].x === 5)

let drafting = resetDraft(live)
check('entering studio mode starts from what is on air', !isDraftDirty(drafting) && editedStudio(drafting).scenes === live.scenes)
drafting = commitEdit(drafting, patchSource(editedStudio(drafting), sceneId, 'cam', { x: 300 }))
drafting = commitEdit(drafting, addSource(editedStudio(drafting), sceneId, source('overlay')))
check('a studio-mode edit leaves the live scenes alone', drafting.scenes === live.scenes && activeScene(drafting).sources[0].x === 0)
check('the editor sees its own edit', activeScene(editedStudio(drafting)).sources.map((s) => `${s.id}:${s.x}`).join(',') === 'cam:300,overlay:0')
check('unpushed changes are reported', isDraftDirty(drafting))

const withScene = commitEdit(drafting, addScene(editedStudio(drafting), 'second', 'Second'))
check(
  'switching scene in studio mode does not switch what is on air',
  withScene.activeSceneId === sceneId && withScene.draft!.activeSceneId === 'second' && withScene.scenes.length === 1
)

const pushed = pushDraft(withScene)
check(
  'pushing puts the draft on air, scene choice included',
  pushed.activeSceneId === 'second' && pushed.scenes.length === 2 && pushed.scenes[0].sources.length === 2
)
check('after a push there is nothing left to push', !isDraftDirty(pushed) && pushed.draft !== null)
check(
  'a pushed draft is still clean after a save and load',
  !isDraftDirty(ensureStudio(JSON.parse(JSON.stringify(pushed)), true))
)
check('discarding returns to what is on air', !isDraftDirty(resetDraft(drafting)) && resetDraft(drafting).scenes === live.scenes)
const left = leaveStudioMode(drafting)
check('leaving studio mode drops what was not pushed', left.draft === null && left.scenes === live.scenes)
check('pushing in live mode is a no-op', pushDraft(live) === live)

const faded = patchSourceEverywhere(drafting, 'cam', { volume: 0.25 })
check(
  'a mixer change reaches the live source and the draft alike',
  faded.scenes[0].sources[0].volume === 0.25 && faded.draft!.scenes[0].sources[0].volume === 0.25 &&
    faded.draft!.scenes[0].sources[0].x === 300
)
const resized = rescaleStudio(drafting, 1280, 720)
check(
  'resizing the canvas carries the draft with it',
  resized.draft!.scenes[0].sources[0].x === 200 && resized.scenes[0].sources[0].width === 67
)
check(
  'a draft survives a save and load',
  ((loaded) =>
    loaded.draft!.scenes[0].sources.map((s) => `${s.id}:${s.x}`).join(',') === 'cam:300,overlay:0' &&
    loaded.scenes[0].sources.length === 1 &&
    loaded.scenes[0].sources[0].x === 0)(ensureStudio(JSON.parse(JSON.stringify(drafting)), true))
)

// ---- animations ------------------------------------------------------------
const box = { width: 400, height: 200 }
const still = JSON.stringify({ alpha: 1, dx: 0, dy: 0, scale: 1 })
check(
  'every arrival ends at rest',
  ['fade', 'slide-left', 'slide-right', 'slide-up', 'slide-down', 'zoom'].every(
    (k) => JSON.stringify(animationFrame(k as never, 1, box, false)) === still
  )
)
check('a pop settles at full size', Math.abs(animationFrame('pop', 1, box, false).scale - 1) < 1e-9)
check('a pop overshoots on the way', animationFrame('pop', 0.6, box, false).scale > 1)
check('no animation is no change at any point', JSON.stringify(animationFrame('none', 0.3, box, true)) === still)
check('every departure starts at rest', JSON.stringify(animationFrame('slide-up', 0, box, true)) === still)
check('a fade starts invisible', animationFrame('fade', 0, box, false).alpha === 0)
check(
  'sliding left arrives from the right and leaves to the left',
  animationFrame('slide-left', 0, box, false).dx === 400 && animationFrame('slide-left', 1, box, true).dx === -400
)
check(
  'sliding up arrives from below and leaves upward',
  animationFrame('slide-up', 0, box, false).dy === 200 && animationFrame('slide-up', 1, box, true).dy === -200
)
check('an animation not yet started holds its first frame', animationFrame('fade', -3, box, false).alpha === 0)
check(
  'every animation setting has a default',
  ANIMATION_FIELDS.every((f) => (COMMON_DEFAULTS as Record<string, unknown>)[f.key] !== undefined)
)
check(
  'a source saved before animations existed gets none',
  ensureStudio({ scenes: [{ id: 'a', name: 'A', sources: [source('old')] }] }, true).scenes[0].sources[0].enter === 'none'
)

// ---- transitions -----------------------------------------------------------
check('a studio saved before transitions existed cuts, as it always did', ensureStudio({}, true).transition.kind === 'cut')
const wildTransition = ensureTransition({ kind: 'spin' as never, durationMs: 99999, cutMs: -5 })
check(
  'a transition is held to what exists and to its ranges',
  wildTransition.kind === 'cut' && wildTransition.durationMs === 5000 && wildTransition.cutMs === 0
)
check(
  'a chosen transition survives a save and load',
  ensureStudio({ transition: { kind: 'stinger', durationMs: 400, path: 'C:\\s.webm', cutMs: 700 } }, true).transition.cutMs === 700
)

// ---- alert text ------------------------------------------------------------
const alertEvent = { actor: 'Ada', detail: 'cheered', amountLabel: '500 bits', message: 'gg', platform: 'Twitch' }
check(
  'the default alert reads name, what happened, then the message',
  formatAlert(undefined, alertEvent).text === 'Ada\ncheered 500 bits\ngg',
  JSON.stringify(formatAlert(undefined, alertEvent).text)
)
check(
  'a line with nothing to say is left out',
  formatAlert('{name}\n{detail} {amount}\n{message}', { actor: 'Ada', detail: 'just followed' }).text === 'Ada\njust followed'
)
check(
  'a template can say anything around the tokens',
  formatAlert('{NAME} just dropped {amount} on {platform}!', alertEvent).text === 'Ada just dropped 500 bits on Twitch!'
)
check('the line with the name is the accented one', formatAlert('New follower\n{name}', alertEvent).accent.join() === '1')
check('an unknown token is left as typed', formatAlert('{name} {nope}', alertEvent).text === 'Ada {nope}')
check('an empty template falls back to the default', formatAlert('   ', alertEvent).text.startsWith('Ada'))
check(
  'a long message is cut short',
  formatAlert('{message}', { actor: 'A', detail: '', message: 'x'.repeat(200) }).text.length === 70
)
check(
  'an alert box with a picture opens it, one without does not',
  resourceKey(source('al', { kind: 'alert', path: 'C:\\a.png' })) !== null && resourceKey(source('al', { kind: 'alert' })) === null
)

// ---- packs -----------------------------------------------------------------
// A pack is somebody else's file. What matters is what it cannot do.
let authored = addScene(base(), 'intro', 'Intro')
authored = addSource(authored, sceneId, source('logo', { kind: 'image', path: 'C:\\art\\logo.png' }))
authored = addSource(authored, sceneId, source('logo2', { kind: 'image', path: 'C:\\art\\logo.png' }))
authored = addSource(authored, sceneId, source('cam', { kind: 'camera', deviceId: 'my-cam' }))
authored = addSource(authored, sceneId, source('win', { kind: 'window', captureId: 'window:1:0', captureName: 'Secret - Notepad' }))
authored = addSource(authored, sceneId, source('fold', { kind: 'folder' }))
authored = dropSource(authored, sceneId, 'cam', 'fold', 'into')
authored = addSource(authored, sceneId, source('al', { kind: 'alert', path: 'C:\\art\\pop.webm', soundPath: 'C:\\art\\ding.mp3' }))
authored = addSource(authored, sceneId, source('nest', { kind: 'scene', sceneId: 'intro' }))
authored = addSource(authored, 'intro', source('show', { kind: 'slideshow', paths: ['C:\\art\\1.png', 'C:\\art\\2.png'] }))
authored = { ...authored, transition: { kind: 'stinger', durationMs: 400, path: 'C:\\art\\sting.webm', cutMs: 600 } }

const built = buildPack(authored, [sceneId, 'intro'], { name: ' Neon ', author: 'Ada', description: '' }, true)
const packed = JSON.stringify(built.pack)
check('a pack names its files by id, never by where they were', !packed.includes('C:\\\\art') && !packed.includes('C:/art'))
check('a file used twice travels once', Object.keys(built.files).length === 6, String(Object.keys(built.files).length))
check('whoever writes the pack is told where each file is', Object.values(built.files).includes('C:\\art\\ding.mp3'))
check('which window was captured does not travel', !packed.includes('Notepad') && !packed.includes('window:1:0'))
check('nor which camera', !packed.includes('my-cam'))
check('the pack is named and trimmed', built.pack.name === 'Neon' && built.pack.author === 'Ada')
check('the stinger travels with it', built.pack.transition?.kind === 'stinger' && built.pack.transition.path.startsWith('asset:'))
const partialPack = buildPack(authored, [sceneId], { name: 'x', author: '', description: '' }, false)
check(
  'a nested scene left out of the pack is not pointed at',
  partialPack.pack.scenes[0].sources.find((s) => s.id === 'nest')!.sceneId === '' && partialPack.pack.transition === null
)

check('something that is not a pack is refused', typeof readPack({ scenes: [] }) === 'string' && typeof readPack(null) === 'string')
check('a pack from a newer version is refused', typeof readPack({ ...built.pack, version: 99 }) === 'string')
check('a pack with no scenes is refused', typeof readPack({ ...built.pack, scenes: [] }) === 'string')
const reread = readPack(JSON.parse(packed)) as ReturnType<typeof withoutData>
check('a pack survives being written and read', typeof reread !== 'string' && reread.scenes.length === 2 && reread.name === 'Neon')

const where: Record<string, string> = {}
for (const id of Object.keys(built.files)) where[id] = `D:\\packs\\${id}`
let counter = 0
const host = addSource({ ...base(), width: 1280, height: 720 }, sceneId, source('mine'))
const installed = installPack(host, reread, where, () => `new-${++counter}`, true)
const added = installed.scenes.slice(1)
check('installing adds scenes and leaves the existing ones alone', installed.scenes[0] === host.scenes[0] && added.length === 2)
check('the scene on show stays on show', installed.activeSceneId === host.activeSceneId)
check('a clashing scene name is suffixed', added[0].name === 'Scene 2' && added[1].name === 'Intro', added.map((s) => s.name).join(','))
check(
  'every scene and source gets a fresh id',
  added.every((sc) => sc.id.startsWith('new-') && sc.sources.every((s) => s.id.startsWith('new-')))
)
const find = (name: string): SceneSource => added.flatMap((s) => s.sources).find((s) => s.name === name)!
check('files point at where they were written', find('logo').path === where[Object.keys(built.files)[0]])
check('a nested scene points at its new copy', find('nest').sceneId === added[1].id)
check('a folder still holds what it held', find('cam').groupId === find('fold').id)
check('a camera arrives with no device chosen', find('cam').deviceId === '')
check('scenes are scaled to the installer\'s canvas', find('logo').width === 67, String(find('logo').width))
check('the stinger is installed with its video', installed.transition.kind === 'stinger' && installed.transition.path.startsWith('D:\\packs'))
check('the transition is only taken when asked', installPack(host, reread, where, () => `n-${++counter}`, false).transition.kind === 'cut')

const hostile = readPack({
  ...JSON.parse(packed),
  scenes: [
    {
      id: 'h',
      name: 'Hostile',
      sources: [
        { id: 't', kind: 'text', fromFile: true, path: 'C:\\Users\\me\\passwords.txt' },
        { id: 'i', kind: 'image', path: 'asset:a999' },
        { id: 'b', kind: 'browser', url: 'file:///C:/Users/me/secret.html' },
        { id: 'b2', kind: 'browser', url: 'https://example.com/overlay' },
        { id: 's', kind: 'slideshow', paths: ['C:\\x.png', 'asset:a1'] },
        { id: 'w', kind: 'window', captureId: 'window:9:0', captureName: 'Bank' }
      ]
    }
  ],
  assets: { a1: { name: '..\\..\\evil.png' }, '../x': { name: 'y.png' } }
}) as ReturnType<typeof withoutData>
const hostileIn = installPack(host, hostile, { a1: 'D:\\packs\\a1' }, () => `h-${++counter}`, true).scenes[1].sources
const byKind = (kind: string, n = 0): SceneSource => hostileIn.filter((s) => s.kind === kind)[n]
check('a pack cannot point a source at a file on the installer\'s disk', byKind('text').path === '')
check('nor at a file it did not bring', byKind('image').path === '')
check('nor open a page from disk', byKind('browser').url === '' && byKind('browser', 1).url === 'https://example.com/overlay')
check('a slide show keeps only the pictures the pack brought', byKind('slideshow').paths!.join() === 'D:\\packs\\a1')
check('nor choose which window is captured', byKind('window').captureId === undefined && byKind('window').captureName === undefined)
check('an asset id that is not one is dropped', Object.keys(hostile.assets).join() === 'a1')
check('an asset name is reduced to a file name', hostile.assets.a1.name === 'evil.png', hostile.assets.a1.name)

// ---- transform ---------------------------------------------------------------
{
  const near = (a: number, b: number): boolean => Math.abs(a - b) < 0.01
  const boxAt = { x: 100, y: 100, width: 200, height: 100 }

  check('an angle is kept within a half turn either way', normalizeAngle(270) === -90 && normalizeAngle(-190) === 170 && normalizeAngle(180) === 180)

  const turned = { ...source('t', boxAt), rotation: 90 }
  const sceneT = { id: 's', name: 's', sources: [turned] }
  check('a rotated source is hit where it is drawn', hitTest(sceneT, 200, 60)?.id === 't')
  check('and not where it would be upright', hitTest(sceneT, 110, 150) === null)

  const east = resizeBox(boxAt, 'e', 350, 400, true)
  check('an edge handle moves only its own side', east.width === 250 && east.height === 100 && east.x === 100 && east.y === 100)
  const north = resizeBox(boxAt, 'n', 0, 50, false)
  check('the top edge holds the bottom still', north.y === 50 && north.height === 150 && north.width === 200)

  // Turned a quarter, the box's own east edge points down the canvas.
  const pulled = resizeBox(boxAt, 'e', 200, 300, false, 90)
  const corner = (b: typeof boxAt, lx: number, ly: number): { x: number; y: number } =>
    rotatePoint(b.x + lx * b.width, b.y + ly * b.height, b.x + b.width / 2, b.y + b.height / 2, 90)
  const beforeW = corner(boxAt, 0, 0.5)
  const afterW = corner(pulled, 0, 0.5)
  check('resizing a rotated box follows the pointer along its own axis', near(pulled.width, 250) && near(pulled.height, 100), `${pulled.width}x${pulled.height}`)
  check('and the opposite edge stays where it was on the canvas', near(beforeW.x, afterW.x) && near(beforeW.y, afterW.y), `${afterW.x},${afterW.y}`)

  const pic = source('p', { kind: 'image', path: 'a.png', x: 0, y: 0, width: 400, height: 200 })
  const cropL = cropBox(pic, 'w', 100, 100)
  check('dragging an edge inwards crops that side', near(cropL.cropLeft, 0.25) && cropL.x === 100 && cropL.width === 300 && cropL.height === 200)
  const cropBack = cropBox({ ...pic, ...cropL }, 'w', -500, 100)
  check('dragging it back out uncrops, and stops at the content\'s edge', cropBack.cropLeft === 0 && near(cropBack.x, 0) && near(cropBack.width, 400))
  const cropCorner = cropBox(pic, 'se', 300, 150)
  check('a corner crops both of its sides', near(cropCorner.cropRight, 0.25) && near(cropCorner.cropBottom, 0.25) && cropCorner.x === 0 && cropCorner.width === 300 && cropCorner.height === 150)
  const cropAll = cropBox(pic, 'w', 5000, 100)
  check('a crop always leaves something to show', cropAll.width >= 16 && cropAll.cropLeft < 1)
  const mirrored = cropBox({ ...pic, flipH: true }, 'w', 100, 100)
  check('on a mirrored source the left handle crops the content\'s right', near(mirrored.cropRight, 0.25) && mirrored.cropLeft === 0)

  const typed = applyCrop(pic, { cropTop: 0.5 })
  check('a crop set by number closes the box in the same way', typed.y === 100 && typed.height === 100 && typed.cropTop === 0.5 && typed.width === 400)
  check('opposite crops cannot meet', cropOf({ cropLeft: 0.9, cropRight: 0.9 }).cropRight < 0.1)
  const part = croppedRect({ cropLeft: 0.25, cropTop: 0.5 }, 800, 400)
  check('a crop is a share of the content, whatever its size', part.x === 200 && part.y === 200 && part.width === 600 && part.height === 200)

  check('a stretched source does not hug its content', hugsItsContent({ kind: 'image', stretch: true }) === false && hugsItsContent({ kind: 'image' }))
  const filled = contentRect({ ...pic, stretch: true }, 100, 100)
  const fitted = contentRect(pic, 100, 100)
  check('stretched content fills the box; otherwise it fits inside', filled.width === 400 && fitted.width === 200 && fitted.x === 100)

  const natural = { width: 1920, height: 1080 }
  const cam = source('c', { kind: 'camera', x: 50, y: 60, width: 320, height: 180 })
  const fit = transformSource(cam, 'fit', 1280, 720, natural)
  check('fit to screen fills the canvas at the content\'s shape', fit.x === 0 && fit.y === 0 && fit.width === 1280 && fit.height === 720 && fit.stretch === false)
  const fitTall = transformSource({ ...cam, cropLeft: 0.5 }, 'fit', 1280, 720, natural)
  check('fitting a cropped source fits what the crop leaves', fitTall.height === 720 && fitTall.width === 640 && fitTall.x === 320, JSON.stringify(fitTall))
  const sideways = transformSource({ ...cam, rotation: 90 }, 'fit', 1280, 720, natural)
  check('a source on its side is fitted the other way up', sideways.width === 720 && sideways.height === 405, JSON.stringify(sideways))
  const stretched = transformSource(cam, 'stretch', 1280, 720, natural)
  check('stretch to screen covers the canvas and gives up the shape', stretched.width === 1280 && stretched.height === 720 && stretched.stretch === true)
  const centred = transformSource(cam, 'center', 1280, 720, natural)
  check('centre on screen moves without resizing', centred.x === 480 && centred.y === 270 && centred.width === 320)
  check('centre horizontally leaves the height alone', JSON.stringify(transformSource(cam, 'centerH', 1280, 720, natural)) === '{"x":480}')
  check('flips toggle', transformSource(cam, 'flipH', 1280, 720, natural).flipH === true && transformSource({ ...cam, flipV: true }, 'flipV', 1280, 720, natural).flipV === false)
  check('quarter turns add up', transformSource({ ...cam, rotation: 90 }, 'rotateCW', 1280, 720, natural).rotation === 180 && transformSource(cam, 'rotateCCW', 1280, 720, natural).rotation === -90)
  const reset = transformSource({ ...cam, rotation: 30, cropLeft: 0.2, flipH: true, stretch: true }, 'reset', 1280, 720, natural)
  check('reset undoes rotation, crop, flip and stretch', reset.rotation === 0 && reset.cropLeft === 0 && reset.flipH === false && reset.stretch === false)
  check('and returns the source to its own size, as far as the canvas allows', reset.width === 1280 && reset.height === 720 && reset.x === 0)

  check('the rotate handle pointing right is a quarter turn', rotationTo(boxAt, 500, 150, false) === 90)
  check('near a quarter turn it settles on it', rotationTo(boxAt, 500, 155, false) === 90)
  check('with snapping it moves in steps of fifteen', rotationTo(boxAt, 300, 60, true) % 15 === 0)
}

// ---- copy, duplicate, order, scenes --------------------------------------------
{
  let n = 0
  const id = (): string => `n${++n}`
  let studio = base()
  for (const s of ['a', 'b', 'c']) studio = addSource(studio, sceneId, source(s))
  const names = (st: StudioConfig): string => activeScene(st).sources.map((s) => s.name).join()

  check('bring to front', names(orderSource(studio, sceneId, 'a', 'front')) === 'b,c,a')
  check('send to back', names(orderSource(studio, sceneId, 'c', 'back')) === 'c,a,b')
  check('already at the front changes nothing', activeScene(orderSource(studio, sceneId, 'c', 'front')) === activeScene(studio))

  const dup = duplicateSource(studio, sceneId, 'b', id)
  check('a duplicate sits directly in front of its original', names(dup.studio) === 'a,b,b 2,c', names(dup.studio))
  check('with an id of its own, reported back', !!dup.id && dup.id !== 'b' && activeScene(dup.studio).sources[2].id === dup.id)

  const withFx = patchSource(studio, sceneId, 'a', { filters: [newFilter('f1', 'blur')] })
  const dupFx = duplicateSource(withFx, sceneId, 'a', id)
  const copyOfA = activeScene(dupFx.studio).sources.find((s) => s.id === dupFx.id)!
  check('a duplicate keeps its filters, under ids of their own', copyOfA.filters!.length === 1 && copyOfA.filters![0].id !== 'f1' && copyOfA.filters![0].kind === 'blur')

  let grouped = addSource(studio, sceneId, source('f', { kind: 'folder' }))
  grouped = dropSource(grouped, sceneId, 'b', 'f', 'into')
  grouped = dropSource(grouped, sceneId, 'c', 'f', 'into')
  const copied = copySources(activeScene(grouped), 'f', id)
  check('copying a folder copies what is in it', copied.length === 3 && copied[0].kind === 'folder' && copied.slice(1).every((s) => s.groupId === copied[0].id))
  const pasted = pasteSources(grouped, sceneId, copied, id)
  const pastedScene = activeScene(pasted)
  const newFolder = pastedScene.sources[pastedScene.sources.length - 1]
  check('pasting it adds a second folder in front, holding the copies', newFolder.kind === 'folder' && newFolder.id !== 'f' && pastedScene.sources.filter((s) => s.groupId === newFolder.id).length === 2)
  check('the originals are untouched', pastedScene.sources.filter((s) => s.groupId === 'f').length === 2 && pastedScene.sources.length === 7)
  check('a source copied out of a folder is pasted loose', copySources(activeScene(grouped), 'b', id)[0].groupId === undefined)

  const second = addScene(studio, 'two', 'Two')
  const twin = duplicateScene({ ...second, activeSceneId: sceneId }, sceneId, id)
  check('a duplicated scene follows its original and is switched to', twin.scenes[1].name === 'Scene copy' && twin.activeSceneId === twin.scenes[1].id && twin.scenes.length === 3)
  check('its sources are copies with ids of their own', twin.scenes[1].sources.length === 3 && twin.scenes[1].sources.every((s) => !['a', 'b', 'c'].includes(s.id)))
  const twinGrouped = duplicateScene(grouped, sceneId, id).scenes[1]
  const twinFolder = twinGrouped.sources.find((s) => s.kind === 'folder')!
  check('folders in a duplicated scene still hold their sources', twinFolder.id !== 'f' && twinGrouped.sources.filter((s) => s.groupId === twinFolder.id).length === 2)
  check('scenes move up and down their list', moveScene(second, 'two', -1).scenes[0].id === 'two' && moveScene(second, 'two', 1) === second)
}

// ---- filters -----------------------------------------------------------------
{
  check('no filters, no canvas filter', cssFilter([]) === '' && cssFilter(undefined) === '')
  check('a colour filter left at rest changes nothing', cssFilter([newFilter('a', 'color')]) === '')
  const css = cssFilter([{ ...newFilter('a', 'color'), saturation: -1, hue: 90 }, { ...newFilter('b', 'blur'), radius: 4 }])
  check('filters are applied in list order', css === 'saturate(0.000) hue-rotate(90deg) blur(4px)', css)
  check('a filter switched off is skipped', cssFilter([{ ...newFilter('b', 'blur'), enabled: false }]) === '')
  check('a shadow can be left to its caller', cssFilter([newFilter('s', 'shadow')], true) === '' && cssFilter([newFilter('s', 'shadow')]).startsWith('drop-shadow('))
  check('the first enabled filter of a kind is the one used', filterOf([{ ...newFilter('a', 'mask'), enabled: false }, newFilter('b', 'mask')], 'mask')?.id === 'b')
  check('a rounding of 50 is a pill', maskRadius({ ...newFilter('m', 'mask'), corner: 50 }, 400, 100) === 50)
  const off = scrollOffset({ ...newFilter('s', 'scroll'), speedX: -100, speedY: 0 }, 2.5, 200, 100)
  check('a scroll wraps at the source\'s own size, either way', off.dx === 150 && off.dy === 0, JSON.stringify(off))

  const cleaned = ensureFilters([
    { id: 'k', kind: 'chroma', keyColor: 'javascript:alert(1)', similarity: 9, smoothness: 'x' },
    { id: 'z', kind: 'not-a-filter' },
    null,
    { kind: 'mask', shape: 'star', corner: -5 }
  ])
  check('filters of an unknown kind are dropped', cleaned.length === 2 && cleaned[0].kind === 'chroma' && cleaned[1].kind === 'mask')
  check('a filter\'s settings are brought into range', cleaned[0].similarity === 1 && cleaned[0].smoothness === 0.08 && cleaned[0].keyColor === '#00ff00')
  check('and its choices to ones that exist', cleaned[1].shape === 'rounded' && cleaned[1].corner === 0 && cleaned[1].enabled === true)
  check('a source gets at most sixteen filters', ensureFilters(Array.from({ length: 40 }, (_, i) => ({ id: `f${i}`, kind: 'blur' }))).length === 16)

  const loaded = ensureStudio({ scenes: [{ id: 's', name: 's', sources: [{ id: 'x', kind: 'image', rotation: 450, cropLeft: 5, blend: 'nope', filters: [{ kind: 'blur', radius: 999 }] } as never] }] }, true).scenes[0].sources[0]
  check('a saved source is brought into range on load', loaded.rotation === 90 && loaded.cropLeft === 0.95 && loaded.blend === 'normal' && loaded.filters![0].radius === 60)
  const old = ensureStudio({ scenes: [{ id: 's', name: 's', sources: [{ id: 'x', kind: 'image' } as never] }] }, true).scenes[0].sources[0]
  check('a source saved before transforms existed is upright and whole', old.rotation === 0 && old.cropLeft === 0 && old.stretch === false && old.filters!.length === 0 && old.blend === 'normal')
}

// ---- the alert studio ------------------------------------------------------------
{
  const cheer = { actor: 'Ada', detail: 'cheered', amountLabel: '500 bits', message: 'gg', platform: 'Twitch' }
  const runs = formatAlert('{name} sent {amount}!', cheer).lines[0]
  check('a line is split into what was typed and what was filled in', runs.map((r) => `${r.token ?? '-'}:${r.text}`).join('|') === 'name:Ada|-: sent |amount:500 bits|-:!', JSON.stringify(runs))
  check('a value that came up empty takes its spaces with it', formatAlert('{detail} {amount}', { actor: 'A', detail: 'followed' }).lines[0].map((r) => r.text).join('') === 'followed')
  check('runs and text agree', formatAlert(undefined, cheer).lines.map((l) => l.map((r) => r.text).join('')).join('\n') === formatAlert(undefined, cheer).text)

  const box = { ...source('al', { kind: 'alert' }), ...SOURCE_DEFAULTS.alert, duration: 6, animMs: 500, exitMs: 1000, waitMs: 2000, textDelayMs: 300 } as SceneSource
  const t = alertTiming(box)
  check('an alert\'s time is its wait, arriving, holding and leaving', t.delay === 2000 && t.enter === 500 && t.hold === 4500 && t.exit === 1000 && t.total === 8000, JSON.stringify(t))
  check('the words arrive after the wait and their own delay', t.textAt === 2300)
  const rushed = alertTiming({ ...box, duration: 1, animMs: 5000, exitMs: 5000 })
  check('arriving and leaving never overrun the time on screen', rushed.enter === 500 && rushed.exit === 500 && rushed.hold === 0)

  const custom = { ...box, template: 'shared', variants: { raid: { template: '{name} raids!', accentColor: '#ff0000' } } } as SceneSource
  check('an event with settings of its own uses them', alertFor(custom, 'raid').template === '{name} raids!' && alertFor(custom, 'raid').accentColor === '#ff0000')
  check('and takes the rest from the box', alertFor(custom, 'raid').duration === 6)
  check('other events are as the box is', alertFor(custom, 'follow') === custom)

  const saved = ensureStudio({ scenes: [{ id: 's', name: 's', sources: [{ id: 'a', kind: 'alert', variants: { raid: { template: 'x', nope: 1, variants: {} }, bogus: { template: 'y' } } } as never] }] }, true).scenes[0].sources[0]
  check('only real events and real settings survive a load', Object.keys(saved.variants!).join() === 'raid' && Object.keys(saved.variants!.raid!).join() === 'template')
  check('an alert box\'s own picture and each event\'s are separate resources', resourceKey(alertFor({ ...custom, id: 'q', path: 'a.png', variants: { raid: { path: 'b.webm' } } }, 'raid')) === 'alert:q:b.webm')

  const carrying = addSource(base(), sceneId, { ...custom, soundPath: 'C:\\s\\ding.mp3', variants: { raid: { path: 'C:\\s\\raid.webm', soundPath: 'C:\\s\\horn.mp3' } } })
  const built = buildPack(carrying, [sceneId], { name: 'p', author: '', description: '' }, false)
  const packedAlert = built.pack.scenes[0].sources[0]
  check('a pack carries each event\'s picture and sound', Object.values(built.files).sort().join() === 'C:\\s\\ding.mp3,C:\\s\\horn.mp3,C:\\s\\raid.webm' && packedAlert.variants!.raid!.path!.startsWith('asset:'))
  const strange = readPack({ ...JSON.parse(JSON.stringify(built.pack)), scenes: [{ id: 'x', name: 'x', sources: [{ ...packedAlert, variants: { raid: { path: 'C:\\Users\\me\\private.png', soundPath: packedAlert.variants!.raid!.soundPath } } }] }] }) as ReturnType<typeof withoutData>
  const landed = installPack(base(), strange, Object.fromEntries(Object.keys(built.files).map((k) => [k, `D:\\packs\\${k}`])), () => `i${++counter}`, false).scenes[1].sources[0]
  check('an installed event points at the files the pack brought', landed.variants!.raid!.soundPath!.startsWith('D:\\packs\\'))
  check('and never at a file on the installer\'s disk', landed.variants!.raid!.path === '')
}

// ---- scene collections, selections, and where an alert came from ----------------
{
  let n = 0
  const id = (): string => `c${++n}`
  let studio = addSource(base(), sceneId, source('a'))
  check('a studio starts with one collection holding its scenes', collectionList(studio).length === 1 && studio.collections.length === 0)

  const added = addCollection(studio, 'IRL', id)
  check('a new collection is switched to and starts with one empty scene', added.collection.name === 'IRL' && added.scenes.length === 1 && added.scenes[0].sources.length === 0)
  check('the scenes that were in use are shelved, not lost', added.collections.length === 1 && added.collections[0].scenes[0].sources[0].id === 'a')
  const back = switchCollection(added, added.collections[0].id)
  check('switching back restores them', back.scenes[0].sources[0].id === 'a' && back.collection.id === studio.collection.id && back.collections[0].name === 'IRL')
  check('switching to a collection that is not there changes nothing', switchCollection(studio, 'nope') === studio)

  const drafting = switchCollection(resetDraft(added), added.collections[0].id)
  check('in studio mode the draft follows the collection', drafting.draft !== null && drafting.draft.scenes === drafting.scenes)

  const copied = addCollection(studio, 'Copy', id, true)
  check('a duplicated collection has the same scenes under ids of its own', copied.scenes[0].sources.length === 1 && copied.scenes[0].sources[0].id !== 'a' && copied.scenes[0].id !== sceneId)
  check('collection names are kept apart', addCollection(added, 'IRL', id).collection.name === 'IRL 2')
  check('renaming keeps clear of the other names', renameCollection(added, studio.collection.name).collection.name === `${studio.collection.name} 2`)

  const removed = removeCollection(added)
  check('removing a collection switches to another', removed.collection.id === studio.collection.id && removed.collections.length === 0)
  check('the last collection cannot be removed', removeCollection(studio) === studio)

  const loaded = ensureStudio({ ...added, collections: [...added.collections, added.collections[0], { id: 'x', name: '', scenes: [] } as never] }, true)
  check('a collection saved twice is loaded once, and an empty one gets a scene', loaded.collections.length === 2 && loaded.collections[1].scenes.length === 1)
  check('a studio saved before collections existed gets one', ensureStudio({ scenes: studio.scenes }, true).collection.name === 'Scenes')
  check('changing the canvas carries shelved scenes along too', rescaleStudio({ ...added, collections: [{ ...added.collections[0], scenes: [{ id: 'q', name: 'q', sources: [source('z', { width: 1920, height: 1080 })] }] }] }, 960, 540).collections[0].scenes[0].sources[0].width === 960)

  const two = addSource(studio, sceneId, source('b', { x: 50 }))
  const moved = patchSources(two, sceneId, { a: { x: 10 }, b: { x: 60 }, ghost: { x: 1 } })
  check('several sources can be changed at once, each its own way', activeScene(moved).sources.map((s) => s.x).join() === '10,60')

  const cheer = { actor: 'Ada', detail: 'cheered', amountLabel: '500 bits', platform: 'Twitch', destination: 'Main channel' }
  check('an alert can say which destination it came from', formatAlert('{name} on {destination}', cheer).text === 'Ada on Main channel')
  check('with no name for the destination it says the platform', formatAlert('{destination}', { ...cheer, destination: undefined }).text === 'Twitch')
  check('values can be written with a dollar sign too', formatAlert('$name cheered $amount on $destination', cheer).text === 'Ada cheered 500 bits on Main channel')
  check('a dollar amount that is not a value is left alone', formatAlert('$name tipped $5 and $cash', cheer).text === 'Ada tipped $5 and $cash')
  check('the name is still found for its colour when written that way', formatAlert('$name', cheer).lines[0][0].token === 'name')
}

// Application and game channels.
{
  const read = ensureStudio(
    {
      audio: {
        channels: [
          { id: 'a', kind: 'app', name: 'Discord', deviceId: 'Discord.exe', deviceName: 'Discord', volume: 0.7 },
          { id: 'g', kind: 'game', name: 'Game audio', deviceId: 'leftover' },
          { id: 'bad', kind: 'app', name: 'Bad', deviceId: '-Command evil' },
          { id: 'none', kind: 'app', name: 'None', deviceId: '' },
          { id: 'odd', kind: 'speaker' as never, name: 'Odd' }
        ]
      }
    } as never,
    true
  ).audio.channels
  const app = read.find((c) => c.id === 'a')
  check('an application channel is kept with its program', !!app && app.kind === 'app' && app.deviceId === 'Discord.exe' && app.volume === 0.7)
  check('a game channel is kept, and needs no device', read.find((c) => c.id === 'g')?.kind === 'game' && read.find((c) => c.id === 'g')?.deviceId === '')
  check('an application channel not naming a program file is dropped', !read.some((c) => c.id === 'bad' || c.id === 'none'))
  check('a channel of a kind not known is an output, as before', read.find((c) => c.id === 'odd')?.kind === 'output')
  check('a new game channel is called Game audio', newAudioChannel('x', 'game', { id: '', name: '' }).name === 'Game audio')
  check('programs are matched without regard to case', sameProgram('Discord.exe', 'discord.EXE') && !sameProgram('a.exe', 'b.exe'))
  check('Game capture\'s window is named as the audio helper wants it', gameWindowId('window:132456:0') === 'window:132456' && gameWindowId('screen:0:0') === null && gameWindowId(null) === null)
}

// ---- per-scene mixer levels ------------------------------------------------
{
  const mic = { ...newAudioChannel('mic', 'input', { id: '', name: 'Mic' }), volume: 0.8 }
  const music = { ...newAudioChannel('music', 'app', { id: 'Spotify.exe', name: 'Spotify' }), volume: 0.5 }
  let s: StudioConfig = {
    ...DEFAULT_STUDIO,
    scenes: [
      { id: 'game', name: 'Gameplay', sources: [] },
      { id: 'brb', name: 'BRB', sources: [] }
    ],
    activeSceneId: 'game',
    draft: null,
    audio: { channels: [mic, music] }
  }
  const at = (st: StudioConfig, id: string) => channelLevel(st, st.audio.channels.find((c) => c.id === id)!)

  s = patchChannel(s, 'mic', { volume: 0.3 })
  check('a strip not following the scene keeps one level', at(s, 'mic').volume === 0.3 && !s.scenes[0].audio)

  s = patchChannel(s, 'mic', { followScene: true })
  check('turning following on keeps the level the strip had', at(s, 'mic').volume === 0.3 && !at(s, 'mic').muted)

  s = patchChannel(s, 'mic', { muted: true })
  check('muting a following strip mutes it in the scene on air only', at(s, 'mic').muted && s.scenes[0].audio?.mic?.muted === true && !s.audio.channels[0].muted)
  check('the scene keeps the volume it had when it was first set', s.scenes[0].audio?.mic?.volume === 0.3)

  s = { ...s, activeSceneId: 'brb' }
  check('another scene not yet set has the strip\'s own level', !at(s, 'mic').muted && at(s, 'mic').volume === 0.3)
  s = patchChannel(s, 'mic', { volume: 0.9 })
  s = { ...s, activeSceneId: 'game' }
  check('each scene keeps its own level', at(s, 'mic').muted && at(s, 'mic').volume === 0.3)
  s = { ...s, activeSceneId: 'brb' }
  check('...and the other one too', at(s, 'mic').volume === 0.9 && !at(s, 'mic').muted)

  const heard = channelsOnAir(s)
  check('what is heard has the levels of the scene on air', heard[0].volume === 0.9 && heard[1] === s.audio.channels[1])

  s = patchChannel(s, 'mic', { boostDb: 6 })
  check('settings other than volume and mute stay the strip\'s own', s.audio.channels[0].boostDb === 6 && s.scenes[1].audio?.mic?.volume === 0.9)

  const drafted = patchChannel({ ...s, draft: { scenes: s.scenes, activeSceneId: 'game' } }, 'mic', { volume: 0.1 })
  check('a level moved while live is in the draft too, so a push keeps it', drafted.draft?.scenes.find((x) => x.id === 'brb')?.audio?.mic?.volume === 0.1)

  const saved = ensureStudio(JSON.parse(JSON.stringify(s)), true)
  check('levels and following survive a save', saved.audio.channels[0].followScene === true && saved.scenes.find((x) => x.id === 'game')?.audio?.mic?.muted === true)
  const messy = ensureStudio({ ...JSON.parse(JSON.stringify(s)), scenes: [{ id: 'x', name: 'X', sources: [], audio: { mic: { volume: 7 }, bad: null, list: [] } }] }, true)
  check('a saved level out of range is pulled back in', messy.scenes[0].audio?.mic?.volume === 1 && messy.scenes[0].audio?.mic?.muted === false && !('bad' in (messy.scenes[0].audio ?? {})))

  s = patchChannel(s, 'mic', { followScene: false })
  check('turning following off goes back to the strip\'s own level', at(s, 'mic').volume === 0.3 && !at(s, 'mic').muted)
}

console.log(failures ? `\n${failures} FAILED` : '\nALL CHECKS PASSED')
process.exit(failures ? 1 : 0)
