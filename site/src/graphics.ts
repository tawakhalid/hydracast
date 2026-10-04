/**
 * Pictures for a channel page - emotes, stickers, banners, panels. A product
 * can carry them beside its scene pack or instead of one. They are only ever
 * images, judged by their bytes rather than their names, and they leave the
 * site one at a time for the gallery or all together as a zip.
 */

export interface Graphic {
  /** Its place in the set; the file is stored under this number. */
  n: number
  name: string
  type: string
  width: number
  height: number
  bytes: number
  /** What it is for, worked out from its size: "Twitch emote", "Kick banner"... */
  use: string
}

export const MAX_GRAPHICS = 60
export const MAX_GRAPHIC_BYTES = 10 * 1024 * 1024

const u16be = (b: Uint8Array, i: number): number => (b[i] << 8) | b[i + 1]
const u16le = (b: Uint8Array, i: number): number => b[i] | (b[i + 1] << 8)
const u24le = (b: Uint8Array, i: number): number => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16)
const u32be = (b: Uint8Array, i: number): number => ((b[i] << 24) >>> 0) + ((b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3])

/** An image's type and size from its first bytes, or null when it is not a PNG, JPEG, GIF or WebP. */
export function imageInfo(b: Uint8Array): { type: string; width: number; height: number } | null {
  if (b.length < 30) return null
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) {
    return { type: 'image/png', width: u32be(b, 16), height: u32be(b, 20) }
  }
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) {
    return { type: 'image/gif', width: u16le(b, 6), height: u16le(b, 8) }
  }
  if (String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP') {
    const chunk = String.fromCharCode(...b.slice(12, 16))
    if (chunk === 'VP8 ') return { type: 'image/webp', width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff }
    if (chunk === 'VP8L') {
      const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24)
      return { type: 'image/webp', width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
    }
    if (chunk === 'VP8X') return { type: 'image/webp', width: u24le(b, 24) + 1, height: u24le(b, 27) + 1 }
    return null
  }
  if (b[0] === 0xff && b[1] === 0xd8) {
    // The size is in the first start-of-frame segment.
    let i = 2
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return null
      const marker = b[i + 1]
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { type: 'image/jpeg', width: u16be(b, i + 7), height: u16be(b, i + 5) }
      }
      i += 2 + u16be(b, i + 2)
    }
  }
  return null
}

/** What a picture of this size is for on Twitch or Kick. */
export function useOf(width: number, height: number): string {
  const is = (w: number, h: number): boolean => width === w && height === h
  if (is(112, 112) || is(56, 56) || is(28, 28)) return 'Emote'
  if (is(72, 72) || is(36, 36) || is(18, 18)) return 'Sub badge'
  if (is(1200, 480)) return 'Twitch profile banner'
  if (is(1280, 700)) return 'Kick banner'
  if (is(1920, 1080)) return 'Offline banner'
  if (width === 320 && height >= 60 && height <= 600) return 'Panel'
  if (is(256, 256) || is(128, 128)) return 'Profile picture'
  if (width === height && width >= 128) return 'Sticker'
  return `${width}x${height} image`
}

/* ----------------------------------------------------------------- zip ---*/

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(data: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/**
 * A zip of files kept as they are. Pictures are already compressed, so
 * squeezing them again would only cost time.
 */
export function zip(files: { name: string; data: Uint8Array }[]): Uint8Array {
  const encoder = new TextEncoder()
  const parts: Uint8Array[] = []
  const central: Uint8Array[] = []
  let offset = 0
  for (const file of files) {
    const name = encoder.encode(file.name)
    const crc = crc32(file.data)
    const local = new DataView(new ArrayBuffer(30))
    local.setUint32(0, 0x04034b50, true)
    local.setUint16(4, 20, true)
    local.setUint16(6, 0x0800, true) // names are UTF-8
    local.setUint32(14, crc, true)
    local.setUint32(18, file.data.length, true)
    local.setUint32(22, file.data.length, true)
    local.setUint16(26, name.length, true)
    parts.push(new Uint8Array(local.buffer), name, file.data)

    const entry = new DataView(new ArrayBuffer(46))
    entry.setUint32(0, 0x02014b50, true)
    entry.setUint16(4, 20, true)
    entry.setUint16(6, 20, true)
    entry.setUint16(8, 0x0800, true)
    entry.setUint32(16, crc, true)
    entry.setUint32(20, file.data.length, true)
    entry.setUint32(24, file.data.length, true)
    entry.setUint16(28, name.length, true)
    entry.setUint32(42, offset, true)
    central.push(new Uint8Array(entry.buffer), name)
    offset += 30 + name.length + file.data.length
  }
  const size = central.reduce((sum, part) => sum + part.length, 0)
  const end = new DataView(new ArrayBuffer(22))
  end.setUint32(0, 0x06054b50, true)
  end.setUint16(8, files.length, true)
  end.setUint16(10, files.length, true)
  end.setUint32(12, size, true)
  end.setUint32(16, offset, true)
  const all = [...parts, ...central, new Uint8Array(end.buffer)]
  const out = new Uint8Array(all.reduce((sum, part) => sum + part.length, 0))
  let at = 0
  for (const part of all) {
    out.set(part, at)
    at += part.length
  }
  return out
}

/** A file name that is safe inside a zip and on any disk. */
export const safeName = (name: string, fallback: string): string =>
  name
    .replace(/[^\w\-. ]+/g, '')
    .replace(/^\.+/, '')
    .trim()
    .slice(0, 80) || fallback
