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
  /** Copies a source - a folder with what is in it. */
  copySource(scene: Scene, sourceId: string): void {
    sources = copySources(scene, sourceId, () => crypto.randomUUID())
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
