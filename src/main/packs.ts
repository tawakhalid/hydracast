import { randomUUID } from 'crypto'
import fs from 'fs'
import path from 'path'
import type { Pack } from '@shared/pack'
import { PACK_EXTENSION, readPack, withoutData } from '@shared/pack'
import { IMAGE_TYPES, MEDIA_TYPES, TEXT_TYPES } from './media'

/** Larger than this and a pack is refused, written or read: it is held in memory whole. */
const MAX_PACK_BYTES = 400 * 1024 * 1024

const ALLOWED = new Set([...Object.keys(IMAGE_TYPES), ...Object.keys(MEDIA_TYPES), ...TEXT_TYPES])
const extension = (file: string): string => path.extname(file).slice(1).toLowerCase()

/** A pack that has been opened and shown to the user, waiting on their answer. */
const opened = new Map<string, Pack>()

export interface OpenedPack {
  /** Hands the pack back to `installPackFiles`. */
  ticket: string
  /** Without its files' contents. */
  pack: Pack
  bytes: number
}

/** Writes a pack out with the files it uses inside it. */
export async function writePack(
  target: string,
  pack: Pack,
  files: Record<string, string>
): Promise<{ missing: string[] }> {
  const missing: string[] = []
  const assets: Pack['assets'] = {}
  let total = 0
  for (const [id, asset] of Object.entries(pack.assets)) {
    const file = files[id]
    try {
      if (!file || !ALLOWED.has(extension(file))) throw new Error('not a media file')
      const data = await fs.promises.readFile(file)
      total += data.length
      if (total > MAX_PACK_BYTES) throw new Error('This pack is too large - its files come to over 400 MB')
      assets[id] = { name: asset.name, data: data.toString('base64') }
    } catch (err) {
      if ((err as Error).message.startsWith('This pack')) throw err
      // A file that has since been moved leaves a gap, not a failed export.
      missing.push(asset.name)
    }
  }
  const file = target.toLowerCase().endsWith(`.${PACK_EXTENSION}`) ? target : `${target}.${PACK_EXTENSION}`
  await fs.promises.writeFile(file, JSON.stringify({ ...pack, assets }), 'utf-8')
  return { missing }
}

/** Reads a pack file and holds it until the user decides whether to install it. */
export async function openPack(file: string): Promise<OpenedPack> {
  const stat = await fs.promises.stat(file)
  if (stat.size > MAX_PACK_BYTES * 1.4) throw new Error('This pack is too large to open')
  let raw: unknown
  try {
    raw = JSON.parse(await fs.promises.readFile(file, 'utf-8'))
  } catch {
    throw new Error('This file is not a Hydracast pack')
  }
  const pack = readPack(raw)
  if (typeof pack === 'string') throw new Error(pack)
  const ticket = randomUUID()
  opened.clear()
  opened.set(ticket, pack)
  return { ticket, pack: withoutData(pack), bytes: stat.size }
}

/**
 * Writes an opened pack's files under `root` and says where each one went.
 *
 * The names come from someone else's file: only the base name is used, behind
 * the asset's own id, and only for the kinds of file a source can show.
 */
export async function installPackFiles(ticket: string, root: string): Promise<Record<string, string>> {
  const pack = opened.get(ticket)
  if (!pack) throw new Error('This pack is no longer open - choose the file again')
  opened.delete(ticket)

  const folder = pack.name.replace(/[^\w\- ]+/g, '').trim().slice(0, 40) || 'pack'
  const dir = path.join(root, `${folder}-${Date.now().toString(36)}`)
  await fs.promises.mkdir(dir, { recursive: true })

  const paths: Record<string, string> = {}
  for (const [id, asset] of Object.entries(pack.assets)) {
    if (!asset.data || !ALLOWED.has(extension(asset.name))) continue
    const name = path.basename(asset.name).replace(/[^\w.\- ]+/g, '_').slice(-80)
    const file = path.join(dir, `${id}-${name}`)
    await fs.promises.writeFile(file, Buffer.from(asset.data, 'base64'))
    paths[id] = file
  }
  return paths
}

export function discardPack(ticket: string): void {
  opened.delete(ticket)
}
