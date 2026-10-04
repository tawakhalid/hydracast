/**
 * The graphics cards in this PC, by the names Windows gives them.
 *
 * Two different things run on a graphics card and they are chosen separately:
 * the studio is drawn on one (Chromium picks it when the app starts), and the
 * stream is encoded on one (ffmpeg, through NVENC, AMF or QuickSync). A PC
 * with a card for the game and a second one built into the processor can put
 * Hydracast's work on the second and leave the first to the game.
 */
import { spawn } from 'child_process'
import { app } from 'electron'
import type { GpuInfo, GpuVendor } from '@shared/types'

const VENDORS: Record<string, GpuVendor> = { '10DE': 'nvidia', '1002': 'amd', '1022': 'amd', '8086': 'intel' }
const ENCODERS: Record<GpuVendor, GpuInfo['encoder']> = { nvidia: 'nvenc', amd: 'amf', intel: 'qsv', other: null }

/** Windows' list of display adapters: a name and a hardware id per line. */
function adapters(): Promise<string> {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') return resolve('')
    let out = ''
    const proc = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-CimInstance Win32_VideoController | ForEach-Object { $_.Name + "`t" + $_.PNPDeviceID }'
      ],
      { windowsHide: true }
    )
    const timer = setTimeout(() => proc.kill(), 10_000)
    proc.stdout.setEncoding('utf-8')
    proc.stdout.on('data', (chunk: string) => (out += chunk))
    proc.on('error', () => resolve(''))
    proc.on('close', () => {
      clearTimeout(timer)
      resolve(out)
    })
  })
}

/**
 * Reads that list. Only real cards on the PCI bus count: remote-desktop and
 * virtual-display adapters can neither draw the studio nor encode.
 */
export function parseAdapters(listing: string): Omit<GpuInfo, 'active'>[] {
  const counts: Partial<Record<GpuVendor, number>> = {}
  const found: (Omit<GpuInfo, 'active'> & { device: string })[] = []
  for (const line of listing.split(/\r?\n/)) {
    const [name, id] = line.split('\t')
    const ids = /^PCI\\VEN_([0-9A-F]{4})&DEV_([0-9A-F]{4})/i.exec(id ?? '')
    if (!name?.trim() || !ids) continue
    const vendor = VENDORS[ids[1].toUpperCase()] ?? 'other'
    const index = counts[vendor] ?? 0
    counts[vendor] = index + 1
    found.push({ name: name.trim(), vendor, encoder: ENCODERS[vendor], index, device: `${ids[1]}:${ids[2]}`.toLowerCase() })
  }
  return found
}

let listing: Promise<string> | null = null

/** The PC's graphics cards, and which one Hydracast is drawing on right now. */
export async function listGpus(): Promise<GpuInfo[]> {
  listing ??= adapters()
  const cards = parseAdapters(await listing) as (Omit<GpuInfo, 'active'> & { device: string })[]
  let active = ''
  try {
    const info = (await app.getGPUInfo('basic')) as { gpuDevice?: { vendorId: number; deviceId: number; active: boolean }[] }
    const device = info.gpuDevice?.find((d) => d.active) ?? info.gpuDevice?.[0]
    if (device) active = `${device.vendorId.toString(16).padStart(4, '0')}:${device.deviceId.toString(16).padStart(4, '0')}`
  } catch {
    // Without it the list is still worth showing; it only cannot say which is in use.
  }
  return cards.map(({ device, ...card }) => ({ ...card, active: device === active }))
}
