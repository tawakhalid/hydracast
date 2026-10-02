import type { Scene, SceneSource, StudioConfig, TransformAction } from '@shared/studio'
import {
  BLEND_MODES,
  dropSource,
  duplicateSource,
  isVisual,
  moveSource,
  orderSource,
  addSource,
  pasteSources,
  patchSource,
  removeSource,
  reorderSource,
  activeScene,
  SOURCE_DEFAULTS,
  transformSource
} from '@shared/studio'
import type { MenuEntry } from '../components/ContextMenu'
import { clipboard } from './clipboard'
import { compositor } from './compositor'

/** The dialogs a source can be opened in. */
export type SourceTool = 'properties' | 'transform' | 'filters'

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
  select: (id: string | null) => void
  open: (tool: SourceTool, id: string) => void
  /** Starts renaming a source in the list. */
  rename: (id: string) => void
  add: () => void
  history: EditHistory
}

const newId = (): string => crypto.randomUUID()

/** Applies one of the Transform commands to a source. */
export function transform(actions: SourceActions, source: SceneSource, action: TransformAction): void {
  const { view } = actions
  const change = transformSource(source, action, view.width, view.height, compositor.fullSize(source))
  actions.edit(patchSource(view, activeScene(view).id, source.id, change))
}

export function copySource(actions: SourceActions, source: SceneSource): void {
  clipboard.copySource(activeScene(actions.view), source.id)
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
  const added = activeScene(next).sources.filter((s) => !before.has(s.id))
  actions.select(added[added.length - 1]?.id ?? null)
}

export function duplicate(actions: SourceActions, source: SceneSource): void {
  const { view } = actions
  const result = duplicateSource(view, activeScene(view).id, source.id, newId)
  actions.edit(result.studio)
  if (result.id) actions.select(result.id)
}

export function remove(actions: SourceActions, source: SceneSource): void {
  const { view } = actions
  actions.edit(removeSource(view, activeScene(view).id, source.id))
  actions.select(null)
}

/** Puts a source into a new folder made where it stands. */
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
  if (source && source.kind !== 'folder') {
    next = moveSource(next, scene.id, id, source.id, null)
    next = dropSource(next, scene.id, source.id, id, 'into')
  }
  actions.edit(next)
  actions.select(id)
}

const historyItems = (history: EditHistory): MenuEntry[] => [
  { label: 'Undo', shortcut: 'Ctrl+Z', disabled: !history.canUndo, onClick: history.undo },
  { label: 'Redo', shortcut: 'Ctrl+Y', disabled: !history.canRedo, onClick: history.redo }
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
  const t = (action: TransformAction) => (): void => transform(actions, source, action)
  const copiedFilters = clipboard.filters()

  const items: MenuEntry[] = []
  if (visual) {
    items.push({
      label: 'Transform',
      items: [
        { label: 'Edit transform...', shortcut: 'Ctrl+E', onClick: () => actions.open('transform', source.id) },
        { label: 'Reset transform', shortcut: 'Ctrl+R', onClick: t('reset') },
        'separator',
        { label: 'Fit to screen', shortcut: 'Ctrl+F', onClick: t('fit') },
        { label: 'Stretch to screen', shortcut: 'Ctrl+S', onClick: t('stretch') },
        { label: 'Centre on screen', shortcut: 'Ctrl+D', onClick: t('center') },
        { label: 'Centre horizontally', onClick: t('centerH') },
        { label: 'Centre vertically', onClick: t('centerV') },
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
    ...historyItems(actions.history)
  )
  if (source.kind !== 'folder') {
    items.push('separator', { label: 'Properties', onClick: () => actions.open('properties', source.id) })
  }
  return items
}
