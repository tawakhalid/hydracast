import fs from 'fs'
import path from 'path'
import { Readable } from 'stream'

export const MEDIA_SCHEME = 'hydra-media'

export const IMAGE_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  svg: 'image/svg+xml'
}

/** The formats Chromium can decode; anything else would open and show nothing. */
export const MEDIA_TYPES: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/mp4',
  webm: 'video/webm',
  mkv: 'video/webm',
  ogv: 'video/ogg',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  flac: 'audio/flac',
  opus: 'audio/ogg'
}

export const TEXT_TYPES = ['txt', 'log', 'csv', 'json', 'md']

const extension = (file: string): string => path.extname(file).slice(1).toLowerCase()

/**
 * Files that live in the vault rather than on disk are opened through this.
 * It throws, in words, when the account may not use the file right now.
 */
let vaultReader: ((file: string) => Buffer) | null = null

export function setVaultReader(reader: (file: string) => Buffer): void {
  vaultReader = reader
}

const inVault = (file: string): boolean => file.startsWith('vault://')

/** Decrypted vault media, kept briefly: a video element asks for a file in many ranges. */
const opened = new Map<string, { data: Buffer; at: number }>()

function openVault(file: string): Buffer {
  if (!vaultReader) throw new Error('The vault is not available')
  const now = Date.now()
  for (const [key, entry] of opened) if (now - entry.at > 60_000) opened.delete(key)
  const hit = opened.get(file)
  if (hit) {
    hit.at = now
    return hit.data
  }
  const data = vaultReader(file)
  opened.set(file, { data, at: now })
  return data
}

/** Forgets what has been opened, so a sign-out takes effect on the next read. */
export function closeVault(): void {
  opened.clear()
}

/** The address the renderer plays a local media file from. */
export function mediaUrl(file: string): string {
  return `${MEDIA_SCHEME}://file/${encodeURIComponent(file)}`
}

/**
 * Serves a local media file to the renderer's video element.
 *
 * Range requests are answered by hand because a video element will not seek -
 * and so will not loop - against a source that cannot serve part of a file.
 * The CORS header is what lets the frames be drawn onto the studio canvas
 * without tainting it, which would make the canvas impossible to record.
 */
export async function serveMedia(request: Request): Promise<Response> {
  let file: string
  try {
    file = decodeURIComponent(new URL(request.url).pathname.slice(1))
  } catch {
    return new Response('Bad request', { status: 400 })
  }
  const type = MEDIA_TYPES[extension(file)]
  if (!type) return new Response('Unsupported media type', { status: 415 })

  let size: number
  let held: Buffer | null = null
  try {
    if (inVault(file)) held = openVault(file)
    size = held ? held.length : (await fs.promises.stat(file)).size
  } catch {
    return new Response('Not found', { status: 404 })
  }
  const stream = (start?: number, end?: number): ReadableStream =>
    held
      ? (Readable.toWeb(Readable.from([held.subarray(start ?? 0, end === undefined ? undefined : end + 1)])) as ReadableStream)
      : (Readable.toWeb(fs.createReadStream(file, start === undefined ? undefined : { start, end })) as ReadableStream)

  const headers: Record<string, string> = {
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store'
  }

  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') ?? '')
  if (!range) {
    return new Response(stream(), {
      status: 200,
      headers: { ...headers, 'Content-Length': String(size) }
    })
  }

  // "bytes=-500" asks for the last 500 bytes; "bytes=500-" for 500 to the end.
  let start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2] || 0))
  let end = range[1] && range[2] ? Number(range[2]) : size - 1
  end = Math.min(end, size - 1)
  if (start > end || start >= size) {
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } })
  }
  start = Math.max(0, start)

  return new Response(stream(start, end), {
    status: 206,
    headers: {
      ...headers,
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Content-Length': String(end - start + 1)
    }
  })
}

/** Reads an image as a data URL, or null when it is missing or not an image. */
export async function readImage(file: string): Promise<string | null> {
  const type = IMAGE_TYPES[extension(file)]
  if (!type) return null
  try {
    const data = inVault(file) ? openVault(file) : await fs.promises.readFile(file)
    return `data:${type};base64,${data.toString('base64')}`
  } catch {
    return null
  }
}

/** Reads the start of a text file - enough for a caption, not a novel. */
export async function readText(file: string): Promise<string | null> {
  if (inVault(file)) {
    try {
      return openVault(file).subarray(0, 16 * 1024).toString('utf-8').replace(/\r\n/g, '\n')
    } catch {
      return null
    }
  }
  try {
    const handle = await fs.promises.open(file, 'r')
    try {
      const buffer = Buffer.alloc(16 * 1024)
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
      return buffer.subarray(0, bytesRead).toString('utf-8').replace(/^﻿/, '').replace(/\r\n/g, '\n')
    } finally {
      await handle.close()
    }
  } catch {
    return null
  }
}
