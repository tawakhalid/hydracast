import type { Scene, SceneSource, StudioConfig, TransformAction } from '@shared/studio'
import {
  BLEND_MODES,
  dropSource,
  isVisual,
  moveSource,
  orderSource,
  addSource,
  pasteSources,
  patchSource,
  patchSources,
  removeSource,
  reorderSource,
  activeScene,
  SOURCE_DEFAULTS,
  transformSource
} from '@shared/studio'
import type { MenuEntry } from '../components/ContextMenu'
import { clipboard } from './clipboard'
import { compositor } from './compositor'
import { knownDisplays, openProjector, refreshDisplays } from './projector'

/** The dialogs a source can be opened in. */
export type SourceTool = 'properties' | 'transform' | 'filters' | 'interact'

/** Undo and redo, as whoever keeps the history offers them. */
export interface EditHistory {
  canUndo: boolean
  canRedo: boolean
  undo: () => void
  redo: () => void
}

export interface SourceActions {
  /** The studio as the editor sees it - the draft in studio mode. */
  view: StudioConfig
  /** Applies an edit of `view`. */
  edit: (next: StudioConfig) => void
  /** Every selected source, the one selected last at the end. */
  selection: string[]
  /** Selects one source, or with `add` toggles it in the selection. */
  select: (id: string | null, add?: boolean) => void
  selectAll: (ids: string[]) => void
  open: (tool: SourceTool, id: string) => void
  /** Starts renaming a source in the list. */
  rename: (id: string) => void
  add: () => void
  history: EditHistory
  /** True in studio mode, where there is a preview apart from what is on air. */
  drafting: boolean
}

const newId = (): string => crypto.randomUUID()

/**
 * What a command applies to: every selected source when the one it was asked
 * of is among several selected, otherwise that one alone.
 */
export function targets(actions: SourceActions, source: SceneSource): SceneSource[] {
  const scene = activeScene(actions.view)
  if (actions.selection.length < 2 || !actions.selection.includes(source.id)) return [source]
  return scene.sources.filter((s) => actions.selection.includes(s.id))
}

/** Applies one of the Transform commands to a source, or to all that are selected. */
export function transform(actions: SourceActions, source: SceneSource, action: TransformAction): void {
  const { view } = actions
  const changes: Record<string, Partial<SceneSource>> = {}
  for (const s of targets(actions, source)) {
    if (!isVisual(s.kind)) continue
    changes[s.id] = transformSource(s, action, view.width, view.height, compositor.fullSize(s))
  }
  actions.edit(patchSources(view, activeScene(view).id, changes))
}

export function copySource(actions: SourceActions, source: SceneSource): void {
  clipboard.copySources(
    activeScene(actions.view),
    targets(actions, source).map((s) => s.id)
  )
}

/** Pastes what was copied in front of `over`, or in front of everything. */
export function pasteSource(actions: SourceActions, over: SceneSource | null = null): void {
  const copied = clipboard.sources()
  if (!copied.length) return
  const { view } = actions
  const scene = activeScene(view)
  const before = new Set(scene.sources.map((s) => s.id))
  const next = pasteSources(view, scene.id, copied, newId, over?.id ?? null, over?.groupId ?? null)
  actions.edit(next)
  const added = activeScene(next).sources.filter((s) => !before.has(s.id) && !s.groupId)
  actions.selectAll(added.map((s) => s.id))
}

/** Copies each target in place: every copy sits directly in front of its original. */
export function duplicate(actions: SourceActions, source: SceneSource): void {
  const scene = activeScene(actions.view)
  let next = actions.view
  const made: string[] = []
  const all = targets(actions, source)
  for (const s of all) {
    // Inside a folder that is being duplicated too, the folder's copy brings it.
    if (s.groupId && all.some((t) => t.id === s.groupId)) continue
    const before = new Set(activeScene(next).sources.map((x) => x.id))
    next = pasteSources(next, scene.id, copyOf(scene, s.id), newId, s.id, s.groupId ?? null)
    const added = activeScene(next).sources.filter((x) => !before.has(x.id))
    // The copy of the source itself, rather than of something in its folder.
    const top = added.find((x) => !x.groupId || before.has(x.groupId)) ?? added[0]
    if (top) made.push(top.id)
  }
  actions.edit(next)
  if (made.length) actions.selectAll(made)
}

/** A source and, for a folder, what is in it - as `pasteSources` wants them. */
function copyOf(scene: Scene, id: string): SceneSource[] {
  const rows = [...scene.sources].reverse()
  const source = rows.find((s) => s.id === id)
  if (!source) return []
  const top = { ...source }
  if (source.kind !== 'folder') delete top.groupId
  return [top, ...rows.filter((s) => s.groupId === id)]
}

export function remove(actions: SourceActions, source: SceneSource): void {
  const { view } = actions
  const sceneId = activeScene(view).id
  let next = view
  for (const s of targets(actions, source)) next = removeSource(next, sceneId, s.id)
  actions.edit(next)
  actions.select(null)
}

/** Puts sources into a new folder made where the front-most of them stands. */
export function groupIntoFolder(actions: SourceActions, source: SceneSource | null): void {
  const { view } = actions
  const scene = activeScene(view)
  const id = newId()
  let next = addSource(view, scene.id, {
    ...SOURCE_DEFAULTS.folder,
    id,
    kind: 'folder',
    name: 'Folder',
    visible: true,
    locked: false,
    opacity: 1,
    x: 0,
    y: 0,
    width: 16,
    height: 16
  })
  // Front-most first, so the folder lands where the front-most one is and the
  // rest keep their order inside it.
  const into = (source ? targets(actions, source) : []).filter((s) => s.kind !== 'folder').reverse()
  if (into.length) {
    next = moveSource(next, scene.id, id, into[0].id, null)
    for (const s of [...into].reverse()) next = dropSource(next, scene.id, s.id, id, 'into')
  }
  actions.edit(next)
  actions.select(id)
}

const historyItems = (history: EditHistory): MenuEntry[] => [
  { label: 'Undo', shortcut: 'Ctrl+Z', disabled: !history.canUndo, onClick: history.undo },
  { label: 'Redo', shortcut: 'Ctrl+Y', disabled: !history.canRedo, onClick: history.redo }
]

/** Where a projector can go: a window, or the whole of any monitor. */
function projectorItems(which: 'program' | 'preview'): MenuEntry[] {
  // Read again for next time: a monitor may have been plugged in since.
  refreshDisplays()
  return [
    { label: 'In a window', onClick: () => openProjector(which, null) },
    ...knownDisplays().map((d) => ({
      label: `Fullscreen on ${d.label}${d.primary ? ' (main)' : ''} - ${d.width}x${d.height}`,
      onClick: () => void openProjector(which, d.id)
    }))
  ]
}

/** The projector entries, which every menu ends with: a backdrop leaves no empty space to click. */
const projectorEntries = (actions: SourceActions): MenuEntry[] => [
  { label: 'Projector - what is on air', items: projectorItems('program') },
  ...(actions.drafting
    ? [{ label: 'Projector - studio preview', items: projectorItems('preview') } as MenuEntry]
    : [])
]

const transformItems = (t: (action: TransformAction) => () => void): MenuEntry[] => [
  { label: 'Fit to screen', shortcut: 'Ctrl+F', onClick: t('fit') },
  { label: 'Stretch to screen', shortcut: 'Ctrl+S', onClick: t('stretch') },
  { label: 'Centre on screen', shortcut: 'Ctrl+D', onClick: t('center') },
  { label: 'Centre horizontally', onClick: t('centerH') },
  { label: 'Centre vertically', onClick: t('centerV') }
]

/**
 * The right-click menu of a source, the same wherever it is opened from. With
 * no source - a click on empty space - it offers what can be done to the scene.
 */
export function sourceMenu(actions: SourceActions, source: SceneSource | null): MenuEntry[] {
  const { view } = actions
  const scene: Scene = activeScene(view)
  const canPaste = clipboard.sources().length > 0

  if (!source) {
    return [
      { label: 'Add source...', onClick: actions.add },
      { label: 'Add folder', onClick: () => groupIntoFolder(actions, null) },
      { label: 'Paste', shortcut: 'Ctrl+V', disabled: !canPaste, onClick: () => pasteSource(actions) },
      {
        label: 'Select all',
        shortcut: 'Ctrl+A',
        disabled: scene.sources.length === 0,
        onClick: () => actions.selectAll(scene.sources.filter((s) => !s.locked).map((s) => s.id))
      },
      'separator',
      ...projectorEntries(actions),
      'separator',
      ...historyItems(actions.history)
    ]
  }

  const many = targets(actions, source)
  const t = (action: TransformAction) => (): void => transform(actions, source, action)
  const changeAll = (patch: Partial<SceneSource>): void =>
    actions.edit(patchSources(view, scene.id, Object.fromEntries(many.map((s) => [s.id, patch]))))

  // Several selected: the commands that make sense for a group of sources.
  if (many.length > 1) {
    const anyVisible = many.some((s) => s.visible)
    const anyUnlocked = many.some((s) => !s.locked)
    return [
      { label: `${many.length} sources selected`, disabled: true },
      'separator',
      {
        label: 'Transform',
        items: [
          ...transformItems(t),
          'separator',
          { label: 'Flip horizontal', onClick: t('flipH') },
          { label: 'Flip vertical', onClick: t('flipV') },
          { label: 'Reset transform', shortcut: 'Ctrl+R', onClick: t('reset') }
        ]
      },
      { label: 'Group into a folder', onClick: () => groupIntoFolder(actions, source) },
      'separator',
      { label: 'Copy', shortcut: 'Ctrl+C', onClick: () => copySource(actions, source) },
      { label: 'Duplicate', onClick: () => duplicate(actions, source) },
      { label: 'Remove', shortcut: 'Del', danger: true, onClick: () => remove(actions, source) },
      'separator',
      { label: anyVisible ? 'Hide' : 'Show', onClick: () => changeAll({ visible: !anyVisible }) },
      { label: anyUnlocked ? 'Lock' : 'Unlock', onClick: () => changeAll({ locked: anyUnlocked }) },
      'separator',
      ...projectorEntries(actions),
      'separator',
      ...historyItems(actions.history)
    ]
  }

  const visual = isVisual(source.kind)
  const change = (patch: Partial<SceneSource>): void =>
    actions.edit(patchSource(view, scene.id, source.id, patch))
  const moved = (next: StudioConfig): boolean => activeScene(next) !== scene
  const step = (delta: -1 | 1): StudioConfig => reorderSource(view, scene.id, source.id, delta)
  const far = (to: 'front' | 'back'): StudioConfig => orderSource(view, scene.id, source.id, to)
  const copiedFilters = clipboard.filters()

  const items: MenuEntry[] = []
  if (visual) {
    items.push({
      label: 'Transform',
      items: [
        { label: 'Edit transform...', shortcut: 'Ctrl+E', onClick: () => actions.open('transform', source.id) },
        { label: 'Reset transform', shortcut: 'Ctrl+R', onClick: t('reset') },
        'separator',
        ...transformItems(t),
        'separator',
        { label: 'Flip horizontal', checked: !!source.flipH, onClick: t('flipH') },
        { label: 'Flip vertical', checked: !!source.flipV, onClick: t('flipV') },
        'separator',
        { label: 'Rotate 90° clockwise', onClick: t('rotateCW') },
        { label: 'Rotate 90° anticlockwise', onClick: t('rotateCCW') },
        { label: 'Rotate 180°', onClick: t('rotate180') }
      ]
    })
  }
  items.push({
    label: 'Order',
    items: [
      { label: 'Bring to front', disabled: !moved(far('front')), onClick: () => actions.edit(far('front')) },
      { label: 'Bring forward', disabled: !moved(step(1)), onClick: () => actions.edit(step(1)) },
      { label: 'Send backward', disabled: !moved(step(-1)), onClick: () => actions.edit(step(-1)) },
      { label: 'Send to back', disabled: !moved(far('back')), onClick: () => actions.edit(far('back')) }
    ]
  })
  if (source.kind !== 'folder') {
    items.push(
      source.groupId
        ? {
            label: 'Take out of its folder',
            onClick: () => {
              // Out, and directly in front of the folder it was in.
              actions.edit(moveSource(view, scene.id, source.id, source.groupId!, null))
            }
          }
        : { label: 'Group into a folder', onClick: () => groupIntoFolder(actions, source) }
    )
  }
  items.push(
    'separator',
    { label: 'Copy', shortcut: 'Ctrl+C', onClick: () => copySource(actions, source) },
    {
      label: 'Paste',
      shortcut: 'Ctrl+V',
      disabled: !canPaste,
      onClick: () => pasteSource(actions, source)
    },
    { label: 'Duplicate', onClick: () => duplicate(actions, source) },
    { label: 'Rename', shortcut: 'F2', onClick: () => actions.rename(source.id) },
    { label: 'Remove', shortcut: 'Del', danger: true, onClick: () => remove(actions, source) },
    'separator'
  )
  if (visual) {
    const count = source.filters?.length ?? 0
    items.push(
      {
        label: count ? `Filters (${count})...` : 'Filters...',
        onClick: () => actions.open('filters', source.id)
      },
      { label: 'Copy filters', disabled: !count, onClick: () => clipboard.copyFilters(source) },
      {
        label: 'Paste filters',
        disabled: !copiedFilters,
        onClick: () => change({ filters: [...(source.filters ?? []), ...(copiedFilters ?? [])].slice(0, 16) })
      },
      {
        label: 'Blending mode',
        items: BLEND_MODES.map((mode) => ({
          label: mode.label,
          checked: (source.blend ?? 'normal') === mode.value,
          onClick: () => change({ blend: mode.value })
        }))
      },
      'separator'
    )
  }
  if (source.kind === 'browser') {
    items.push(
      { label: 'Interact...', onClick: () => actions.open('interact', source.id) },
      { label: 'Refresh the page', onClick: () => compositor.refresh(source) },
      'separator'
    )
  }
  items.push(
    {
      label: source.visible ? 'Hide' : 'Show',
      onClick: () => change({ visible: !source.visible })
    },
    {
      label: source.locked ? 'Unlock' : 'Lock',
      onClick: () => change({ locked: !source.locked })
    },
    'separator',
    ...projectorEntries(actions),
    'separator',
    ...historyItems(actions.history)
  )
  if (source.kind !== 'folder') {
    items.push('separator', { label: 'Properties', onClick: () => actions.open('properties', source.id) })
  }
  return items
}
