import type { SourceFilter } from '@shared/filters'
import type { Scene, SceneSource } from '@shared/studio'
import { copySources } from '@shared/studio'

/**
 * What Copy last took, for Paste. It is kept here rather than in a component
 * so a source copied from the preview can be pasted from the sources list, and
 * into another scene.
 */
let sources: SceneSource[] = []
let filters: SourceFilter[] | null = null

export const clipboard = {
  /** Copies sources - a folder with what is in it - keeping their order. */
  copySources(scene: Scene, ids: string[]): void {
    const wanted = new Set(ids)
    // Front-most first, as the list shows them. Something inside a folder that
    // is itself being copied comes along with the folder, not a second time.
    sources = [...scene.sources]
      .reverse()
      .filter((s) => wanted.has(s.id) && !(s.groupId && wanted.has(s.groupId)))
      .flatMap((s) => copySources(scene, s.id, () => crypto.randomUUID()))
  },
  /** What was copied, front-most first. Empty when nothing has been. */
  sources: (): SceneSource[] => sources,

  copyFilters(source: SceneSource): void {
    filters = structuredClone(source.filters ?? [])
  },
  /** The copied filters with ids of their own, or null when none were copied. */
  filters: (): SourceFilter[] | null =>
    filters ? filters.map((f) => ({ ...f, id: crypto.randomUUID() })) : null
}
