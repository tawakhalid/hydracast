/**
 * Packs: scenes, their sources and the files they use, as one file that can be
 * handed to someone else - the unit a creator shares and a store would sell.
 *
 * A pack is somebody else's file, so reading one is written defensively. It
 * may only refer to the files it carries: a path it names itself is dropped,
 * because a text source pointed at a file on the installer's own disk would
 * put that file on stream. Pages it opens must be on the web, not on disk.
 * And nothing tied to the author's machine - which window, which camera -
 * travels with it.
 */
import type { Scene, SceneSource, SceneTransition, StudioConfig } from './studio'
import { addStinger, ensureSceneList, ensureTransition, rescaleStudio, uniqueName } from './studio'
import { isVaultPath } from './site'

export const PACK_FORMAT = 'hydracast-pack'
export const PACK_VERSION = 1
export const PACK_EXTENSION = 'hydrapack'

/** How a source inside a pack refers to a file the pack carries. */
const ASSET = 'asset:'

export interface PackAsset {
  /** The file's own name, kept for its extension and for the reader. */
  name: string
  /** Base64. Absent from a pack that has had its files written out. */
  data?: string
}

export interface PackMeta {
  name: string
  author: string
  description: string
}

export interface Pack extends PackMeta {
  format: typeof PACK_FORMAT
  version: number
  /** The canvas the scenes were laid out on; they are scaled to the installer's. */
  canvas: { width: number; height: number }
  scenes: Scene[]
  /** The author's scene transition, offered on install. */
  transition: SceneTransition | null
  assets: Record<string, PackAsset>
}

const fileName = (file: string): string => file.split(/[\\/]/).pop() || 'file'

/** An alert box's per-event settings with each file they name passed through `fn`. */
function mapVariantFiles(
  variants: NonNullable<SceneSource['variants']>,
  fn: (file: string | undefined) => string
): NonNullable<SceneSource['variants']> {
  const out: NonNullable<SceneSource['variants']> = {}
  for (const [kind, variant] of Object.entries(variants)) {
    const next = { ...variant }
    if (next.path !== undefined) next.path = fn(next.path)
    if (next.soundPath !== undefined) next.soundPath = fn(next.soundPath)
    out[kind as keyof typeof out] = next
  }
  return out
}

/**
 * Builds a pack from some of a studio's scenes. The result names its files by
 * id; `files` says where each is on disk, for whoever writes the pack out.
 */
export function buildPack(
  studio: StudioConfig,
  sceneIds: string[],
  meta: PackMeta,
  withTransition: boolean
): { pack: Pack; files: Record<string, string> } {
  const files: Record<string, string> = {}
  const assets: Record<string, PackAsset> = {}
  const ids = new Map<string, string>()
  const carry = (file: string | undefined): string => {
    // What came through an account stays with that account: a source built on
    // a purchased file is exported without it.
    if (!file || isVaultPath(file)) return ''
    let id = ids.get(file)
    if (!id) {
      id = `a${ids.size + 1}`
      ids.set(file, id)
      files[id] = file
      assets[id] = { name: fileName(file) }
    }
    return `${ASSET}${id}`
  }

  const included = new Set(sceneIds)
  const scenes = studio.scenes
    .filter((scene) => included.has(scene.id))
    .map((scene) => ({
      ...scene,
      sources: scene.sources.map((source) => {
        const out: SceneSource = { ...source }
        // Which window, display or device is the installer's to choose.
        delete out.captureId
        delete out.captureName
        if (out.deviceId !== undefined) out.deviceId = ''
        if (out.path !== undefined) out.path = carry(out.path)
        if (out.soundPath !== undefined) out.soundPath = carry(out.soundPath)
        if (out.paths) out.paths = out.paths.map(carry).filter(Boolean)
        if (out.variants) out.variants = mapVariantFiles(out.variants, carry)
        if (out.kind === 'scene' && !included.has(out.sceneId ?? '')) out.sceneId = ''
        return out
      })
    }))

  const transition =
    withTransition && studio.transition.kind !== 'cut'
      ? { ...studio.transition, path: studio.transition.kind === 'stinger' ? carry(studio.transition.path) : '' }
      : null

  return {
    pack: {
      format: PACK_FORMAT,
      version: PACK_VERSION,
      name: meta.name.trim() || 'Untitled pack',
      author: meta.author.trim(),
      description: meta.description.trim(),
      canvas: { width: studio.width, height: studio.height },
      scenes,
      transition,
      assets
    },
    files
  }
}

const text = (value: unknown, max: number): string =>
  typeof value === 'string' ? value.slice(0, max) : ''

/** Checks that something read from a file is a pack. Returns it, or why it is not. */
export function readPack(raw: unknown): Pack | string {
  if (!raw || typeof raw !== 'object') return 'This is not a Hydracast pack'
  const pack = raw as Partial<Pack>
  if (pack.format !== PACK_FORMAT) return 'This is not a Hydracast pack'
  if (typeof pack.version !== 'number' || pack.version > PACK_VERSION) {
    return 'This pack was made with a newer Hydracast - update to install it'
  }
  const scenes = ensureSceneList(pack.scenes)
  if (!scenes.length) return 'This pack has no scenes in it'

  const assets: Record<string, PackAsset> = {}
  if (pack.assets && typeof pack.assets === 'object') {
    for (const [id, asset] of Object.entries(pack.assets)) {
      if (!/^a\d{1,5}$/.test(id) || !asset || typeof asset !== 'object') continue
      assets[id] = {
        name: fileName(text(asset.name, 200)),
        ...(typeof asset.data === 'string' ? { data: asset.data } : {})
      }
    }
  }
  const width = Number(pack.canvas?.width)
  const height = Number(pack.canvas?.height)
  return {
    format: PACK_FORMAT,
    version: pack.version,
    name: text(pack.name, 80).trim() || 'Untitled pack',
    author: text(pack.author, 80).trim(),
    description: text(pack.description, 600).trim(),
    canvas: {
      width: width >= 160 && width <= 3840 ? width : 1920,
      height: height >= 90 && height <= 3840 ? height : 1080
    },
    scenes,
    transition: pack.transition ? ensureTransition(pack.transition) : null,
    assets
  }
}

/** The same pack without its files' contents, small enough to pass around. */
export function withoutData(pack: Pack): Pack {
  const assets: Record<string, PackAsset> = {}
  for (const [id, asset] of Object.entries(pack.assets)) assets[id] = { name: asset.name }
  return { ...pack, assets }
}

/**
 * Adds a pack's scenes to a studio. `paths` says where each of its files was
 * written; a source naming a file the pack did not bring is left without one.
 * Every scene and source gets a fresh id, so installing a pack twice - or one
 * built from these very scenes - never collides with what is already there.
 * The scene on show is left as it is.
 */
export function installPack(
  studio: StudioConfig,
  pack: Pack,
  paths: Record<string, string>,
  newId: () => string,
  withTransition: boolean
): StudioConfig {
  const local = (file: string | undefined): string =>
    file?.startsWith(ASSET) ? (paths[file.slice(ASSET.length)] ?? '') : ''

  const sceneIds = new Map(pack.scenes.map((scene) => [scene.id, newId()]))
  const taken = studio.scenes.map((s) => s.name)
  const scenes = pack.scenes.map((scene) => {
    const sourceIds = new Map(scene.sources.map((s) => [s.id, newId()]))
    const name = uniqueName(scene.name, taken, 'Scene')
    taken.push(name)
    return {
      id: sceneIds.get(scene.id)!,
      name,
      sources: scene.sources.map((source) => {
        const out: SceneSource = { ...source, id: sourceIds.get(source.id)! }
        delete out.captureId
        delete out.captureName
        if (out.deviceId !== undefined) out.deviceId = ''
        if (out.path !== undefined) out.path = local(out.path)
        if (out.soundPath !== undefined) out.soundPath = local(out.soundPath)
        if (out.paths) out.paths = out.paths.map(local).filter(Boolean)
        if (out.variants) out.variants = mapVariantFiles(out.variants, local)
        if (out.url !== undefined && !/^https?:\/\//i.test(out.url.trim())) out.url = ''
        if (out.groupId) out.groupId = sourceIds.get(out.groupId)
        if (out.groupId === undefined) delete out.groupId
        if (out.kind === 'scene') out.sceneId = sceneIds.get(out.sceneId ?? '') ?? ''
        return out
      })
    }
  })

  // Laid out on the author's canvas, so carried to this one the way a change
  // of canvas size carries a studio's own scenes.
  const fitted = rescaleStudio(
    { ...studio, width: pack.canvas.width, height: pack.canvas.height, scenes, draft: null },
    studio.width,
    studio.height
  ).scenes

  let transition = studio.transition
  if (withTransition && pack.transition) {
    const path = pack.transition.kind === 'stinger' ? local(pack.transition.path) : ''
    // A stinger that lost its video is not a transition worth switching to.
    if (pack.transition.kind !== 'stinger' || path) transition = { ...pack.transition, path }
  }
  const next = { ...studio, scenes: [...studio.scenes, ...fitted], transition }
  // The pack's stinger is remembered under the pack's name whether or not it
  // was switched to, so it can be chosen later.
  const stinger = pack.transition?.kind === 'stinger' ? local(pack.transition.path) : ''
  return stinger ? addStinger(next, { ...pack.transition!, path: stinger }, pack.name) : next
}
