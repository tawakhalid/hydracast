/**
 * End-to-end check of the built-in studio, in real Chromium:
 *  1. Boot the real IngestServer.
 *  2. Run the real compositor in a hidden window and have it record a scene.
 *  3. Pipe that recording through the real StudioFeed into the ingest.
 *  4. Confirm the ingest sees the stream the studio was configured to produce.
 *
 * The window is never shown, which is the case that matters: the studio has to
 * keep producing frames while Hydracast sits minimised behind a game.
 *
 * Kept out of `npm test` for the same reason as test:stacking - it needs a
 * real window and a loopback RTMP publish, neither of which a CI runner has.
 */
import { app, BrowserWindow, ipcMain } from 'electron'
import path from 'path'
import { IngestServer } from '../src/main/ingest'
import { resolveFfmpeg } from '../src/main/relay'
import { buildFeedArgs, resolveFeedEncoder, StudioFeed } from '../src/main/studio'
import { OutputCapture } from '../src/main/loopback'
import { DEFAULT_STUDIO, ensureStudio } from '../src/shared/studio'
import type { AppSettings } from '../src/shared/types'
import { DEFAULT_SETTINGS } from '../src/shared/types'

const settings: AppSettings = { ...DEFAULT_SETTINGS, rtmpPort: 21935, httpPort: 28787 }
const studio = ensureStudio({ ...DEFAULT_STUDIO, width: 1280, height: 720, fps: 30 }, true)

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

let failures = 0
const check = (label: string, pass: boolean, extra = ''): void => {
  if (!pass) failures++
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}${extra ? '   (' + extra + ')' : ''}`)
}

setTimeout(() => {
  console.log('RESULT timeout')
  app.exit(2)
}, 90000)

app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')
app.commandLine.appendSwitch('disable-renderer-backgrounding')
app.commandLine.appendSwitch('disable-background-timer-throttling')
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required')

void app.whenReady().then(async () => {
  const args = buildFeedArgs(studio, 'libx264', 'rtmp://127.0.0.1/live/k').join(' ')
  check('the feed reads the recording from stdin', args.includes('-i pipe:0'))
  check('the feed encodes at the studio bitrate', args.includes(`-b:v ${studio.videoBitrate}k`))
  check('a keyframe lands every two seconds', args.includes(`-g ${studio.fps * 2}`))
  check('the canvas size is the output size', args.includes(`scale=${studio.width}:${studio.height}`))

  const auto = await resolveFeedEncoder(settings, 'auto')
  check('auto resolves to an encoder that opened', !!auto, auto)

  const ingest = new IngestServer(settings)
  ingest.on('log', (_l: string, m: string) => console.log(`      [ingest] ${m}`))
  await ingest.start(settings)
  await sleep(500)

  const feed = new StudioFeed()
  feed.on('log', (_l: string, m: string) => console.log(`      [feed] ${m}`))
  let chunks = 0
  let bytes = 0
  ipcMain.on('studio:chunk', (_e, generation: number, chunk: ArrayBuffer) => {
    if (generation !== 1) return
    chunks++
    bytes += chunk.byteLength
    feed.write(Buffer.from(chunk))
  })
  ipcMain.on('studio:log', (_e, level: string, m: string) => console.log(`      [page ${level}] ${m}`))
  ipcMain.handle('studio:restart', (_e, reason?: string) => {
    console.log(`      [page] restart requested: ${reason}`)
    return true
  })
  ipcMain.handle('studio:capture-sources', () => [])

  const win = new BrowserWindow({
    width: 800,
    height: 600,
    show: false,
    webPreferences: { nodeIntegration: true, contextIsolation: false, backgroundThrottling: false }
  })
  win.webContents.on('console-message', (_e, _level, message) => console.log(`      [console] ${message}`))
  const ready = new Promise<{ canvas: string }>((resolve) => ipcMain.once('page-ready', (_e, info) => resolve(info)))
  await win.loadFile(path.join(__dirname, 'studio-feed.html'))
  const info = await ready
  check('the canvas takes the studio size', info.canvas === '1280x720', info.canvas)

  feed.start(resolveFfmpeg(settings), buildFeedArgs(studio, auto, ingest.localSourceUrl))
  win.webContents.send('studio-encode', 1)

  for (let i = 0; i < 25 && !ingest.getState().publishing; i++) await sleep(1000)
  check('the recorder produced data while hidden', chunks > 10, `${chunks} chunks, ${bytes} bytes`)
  check('the studio published into the ingest', ingest.getState().publishing)

  await sleep(8000)
  ingest.poll()
  const st = ingest.getState()
  check('the stream has the canvas resolution', st.width === 1280 && st.height === 720, `${st.width}x${st.height}`)
  check('the stream runs at the studio frame rate', Math.abs(st.fps - 30) <= 1, `${st.fps} fps`)
  check('video is H.264', /264|avc/i.test(st.videoCodec), st.videoCodec)
  check('an audio track is present with every channel off', /aac/i.test(st.audioCodec), st.audioCodec)
  check('media is flowing', st.bitrateKbps > 100, `${st.bitrateKbps} kbps`)
  check('the encoder is still running', feed.running)

  win.webContents.send('studio-encode', 0)
  await feed.stop()
  check('the encoder stops cleanly', !feed.running)
  await sleep(600)
  check('the ingest sees the studio leave', !ingest.getState().publishing)

  // ---- the mixer and studio mode, in the same real page ----
  interface Probe {
    playing: number
    muted: number
    monitored: number
    status: string
    detail: string
    colours: { live: string; draft: string }
    released: boolean
    midFade: number[]
    afterFade: number[]
    afterCut: number[]
    midEnter: number[]
    afterEnter: number[]
    beforeAlert: { lit: number; yellow: boolean }
    duringAlert: { lit: number; yellow: boolean }
    afterAlert: { lit: number; yellow: boolean }
    rotated: { side: number[]; above: number[] }
    grey: number[]
    masked: { corner: number[]; centre: number[] }
    cropped: number[]
    flipped: number[]
    keyed: { left: number[]; right: number[] }
    waiting: { cyan: boolean; magenta: boolean; any: boolean }
    shared: { cyan: boolean; magenta: boolean; any: boolean }
    own: { cyan: boolean; magenta: boolean; any: boolean }
  }
  const probed = new Promise<Probe>((resolve) => ipcMain.once('probe-done', (_e, p) => resolve(p)))
  win.webContents.send('studio-probe')
  const probe = await probed
  check('a captured output device opens on the mixer', probe.status === 'ok', `${probe.status} ${probe.detail}`)
  check(
    'its sound comes through the gate, compressor and fader',
    probe.playing > 0.1 && probe.playing < 0.9,
    `peak ${probe.playing.toFixed(3)}`
  )
  check('muting the channel silences it', probe.muted < 0.01, `peak ${probe.muted.toFixed(3)}`)
  check('a monitor-only channel still meters', probe.monitored > 0.1, `peak ${probe.monitored.toFixed(3)}`)
  check('taking a channel off the mixer stops its capture', probe.released)
  check('studio mode leaves the live canvas alone', probe.colours.live === '0,0,255', probe.colours.live)
  check(
    'the draft is painted on its own canvas, hidden folder and all',
    probe.colours.draft === '255,0,0',
    probe.colours.draft
  )

  check(
    'half-way through a fade both scenes show',
    probe.midFade[0] > 10 && probe.midFade[2] > 10,
    probe.midFade.join(',')
  )
  check('the fade ends on the new scene', probe.afterFade.join(',') === '0,0,255', probe.afterFade.join(','))
  check('a cut is immediate', probe.afterCut.join(',') === '255,0,0', probe.afterCut.join(','))
  check(
    'a source shown with a fade is part-way in',
    probe.midEnter[1] > 20 && probe.midEnter[1] < 250,
    probe.midEnter.join(',')
  )
  check('and ends fully shown', probe.afterEnter.join(',') === '0,255,0', probe.afterEnter.join(','))
  check('an alert box shows nothing while nothing has happened', probe.beforeAlert.lit === 0)
  check(
    'a test alert is drawn, its name in the accent colour',
    probe.duringAlert.lit > 0.02 && probe.duringAlert.yellow,
    `${(probe.duringAlert.lit * 100).toFixed(1)}% lit`
  )
  check('and leaves when its time is up', probe.afterAlert.lit === 0)

  const sum = (rgb: number[]): number => rgb[0] + rgb[1] + rgb[2]
  check(
    'a rotated source is painted turned about its centre',
    sum(probe.rotated.side) > 700 && sum(probe.rotated.above) < 30,
    `${probe.rotated.side.join(',')} / ${probe.rotated.above.join(',')}`
  )
  check(
    'a colour filter takes the colour out of a source',
    Math.abs(probe.grey[0] - probe.grey[1]) < 12 && Math.abs(probe.grey[1] - probe.grey[2]) < 12 && sum(probe.grey) > 60,
    probe.grey.join(',')
  )
  check(
    'a shape mask cuts the corners off and leaves the middle',
    sum(probe.masked.corner) < 30 && sum(probe.masked.centre) > 700,
    `${probe.masked.corner.join(',')} / ${probe.masked.centre.join(',')}`
  )
  check(
    'a cropped, stretched picture shows only what the crop leaves',
    probe.cropped[0] > 200 && probe.cropped[1] < 60,
    probe.cropped.join(',')
  )
  check('a flipped picture is mirrored', probe.flipped[0] > 200 && probe.flipped[1] < 60, probe.flipped.join(','))
  check(
    'a chroma key removes the key colour and shows what is behind',
    probe.keyed.left[2] > 200 && probe.keyed.left[1] < 60,
    probe.keyed.left.join(',')
  )
  check(
    'and leaves the rest of the picture',
    probe.keyed.right[0] > 150 && probe.keyed.right[2] < 80,
    probe.keyed.right.join(',')
  )
  check('an alert shows nothing while it waits', !probe.waiting.any)
  check('then shows the amount in its own colour', probe.shared.cyan && !probe.shared.magenta)
  check(
    'an event with a look of its own uses it, without the wait',
    probe.own.magenta && !probe.own.cyan
  )

  // The helper itself. What it finds depends on the machine, so this reports
  // rather than judges - except that a device it lists must open.
  const capture = new OutputCapture(
    () => undefined,
    () => undefined,
    (_l, m) => console.log(`      [audio] ${m}`)
  )
  const devices = await capture.list()
  console.log(`      [audio] ${devices.length} output device(s): ${devices.map((d) => d.name).join(' | ')}`)
  if (devices.length) {
    const rate = await capture.open(devices[0].id).catch((err: Error) => err.message)
    check('a listed output device can be captured', typeof rate === 'number' && rate > 0, String(rate))
    capture.stop()
  }

  await ingest.stop()
  console.log(failures ? `\n${failures} FAILED` : '\nALL CHECKS PASSED')
  app.exit(failures ? 1 : 0)
})
