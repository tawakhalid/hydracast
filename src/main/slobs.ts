import fs from 'fs'
import path from 'path'
import type { SlobsCollection, SlobsImport, SlobsOptions } from '@shared/slobs'
import { convertSlobs, isSlobsCollection, remapSlobsFiles, slobsSummary } from '@shared/slobs'
import { IMAGE_TYPES, MEDIA_TYPES, TEXT_TYPES } from './media'

const ALLOWED = new Set([...Object.keys(IMAGE_TYPES), ...Object.keys(MEDIA_TYPES), ...TEXT_TYPES])
/** Larger than this and a collection file is not read; they are a few hundred KB. */
const MAX_COLLECTION_BYTES = 40 * 1024 * 1024
/** No single overlay file is copied past this. */
const MAX_FILE_BYTES = 1024 * 1024 * 1024

function readJson(file: string): unknown {
  if (fs.statSync(file).size > MAX_COLLECTION_BYTES) throw new Error('That file is too large to be a scene collection')
  return JSON.parse(fs.readFileSync(file, 'utf-8'))
}

/**
 * Finds the scene collections Streamlabs Desktop keeps under the user's
 * profile. Returns none when Streamlabs is not installed, has never been run,
 * or keeps its files some way this does not know.
 */
export function listSlobsCollections(appData: string): SlobsCollection[] {
  const dir = path.join(appData, 'slobs-client', 'SceneCollections')
  let manifest: { activeId?: unknown; collections?: unknown }
  try {
    manifest = readJson(path.join(dir, 'manifest.json')) as typeof manifest
  } catch {
    return []
  }
  const out: SlobsCollection[] = []
  for (const entry of Array.isArray(manifest.collections) ? manifest.collections : []) {
    if (!entry || typeof entry !== 'object' || entry.deleted) continue
    const id = typeof entry.id === 'string' ? entry.id : ''
    // The id becomes a file name, so it is held to what Streamlabs' ids look like.
    if (!/^[\w-]{1,80}$/.test(id)) continue
    const file = path.join(dir, `${id}.json`)
    try {
      const raw = readJson(file)
      if (!isSlobsCollection(raw)) continue
      out.push({
        file,
        name: typeof entry.name === 'string' && entry.name.trim() ? entry.name.trim() : 'Scenes',
        modified: Date.parse(String(entry.modified)) || fs.statSync(file).mtimeMs,
        ...slobsSummary(raw),
        active: id === manifest.activeId
      })
    } catch {
      /* a collection that cannot be read is simply not offered */
    }
  }
  return out.sort((a, b) => Number(b.active) - Number(a.active) || b.modified - a.modified)
}

/**
 * Reads a collection and converts it, copying the overlay files it uses into
 * `root` so the scenes go on working after Streamlabs is uninstalled.
 */
export async function importSlobsCollection(
  file: string,
  name: string,
  options: SlobsOptions,
  root: string,
  makeId: () => string
): Promise<SlobsImport> {
  let raw: unknown
  try {
    raw = readJson(file)
  } catch {
    throw new Error('That file could not be read as a Streamlabs scene collection')
  }
  if (!isSlobsCollection(raw)) throw new Error('That file is not a Streamlabs scene collection')
  const result = convertSlobs(raw, name, options, makeId)

  const folder = result.name.replace(/[^\w\- ]+/g, '').trim().slice(0, 40) || 'streamlabs'
  const dir = path.join(root, `${folder}-${Date.now().toString(36)}`)
  const copied: Record<string, string> = {}
  const missing: string[] = []
  let made = false
  for (const [index, source] of result.files.entries()) {
    const extension = path.extname(source).slice(1).toLowerCase()
    try {
      const stat = await fs.promises.stat(source)
      if (!stat.isFile() || !ALLOWED.has(extension) || stat.size > MAX_FILE_BYTES) throw new Error('skipped')
      if (!made) {
        await fs.promises.mkdir(dir, { recursive: true })
        made = true
      }
      const safe = path.basename(source).replace(/[^\w.\- ]+/g, '_').slice(-80)
      const target = path.join(dir, `${index + 1}-${safe}`)
      await fs.promises.copyFile(source, target)
      copied[source] = target
    } catch {
      // Left pointing where Streamlabs had it: it may yet turn up there.
      missing.push(path.basename(source))
    }
  }
  const remapped = remapSlobsFiles(result, copied)
  if (missing.length) {
    remapped.report.notes.push(
      `${missing.length} file${missing.length === 1 ? '' : 's'} could not be found and will show as missing: ${missing.slice(0, 6).join(', ')}${missing.length > 6 ? '...' : ''}`
    )
  }
  return remapped
}
