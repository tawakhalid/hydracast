/**
 * Renderer half of the studio feed check. Runs the real compositor against a
 * stand-in for the preload bridge and reports back over IPC.
 */
import type { StudioConfig } from '../src/shared/studio'
import { DEFAULT_STUDIO, newAudioChannel } from '../src/shared/studio'

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { ipcRenderer } = require('electron')

;(window as unknown as { hydracast: unknown }).hydracast = {
  sendStudioChunk: (generation: number, chunk: ArrayBuffer) =>
    ipcRenderer.send('studio:chunk', generation, chunk),
  restartStudio: (reason?: string) => ipcRenderer.invoke('studio:restart', reason),
  studioLog: (level: string, message: string) => ipcRenderer.send('studio:log', level, message),
  listCaptureSources: () => ipcRenderer.invoke('studio:capture-sources'),
  // One picture is on offer: green on the left half, red on the right.
  readImage: async (file: string) => {
    if (file !== 'halves') return null
    const canvas = document.createElement('canvas')
    canvas.width = 640
    canvas.height = 360
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#00ff00'
    ctx.fillRect(0, 0, 320, 360)
    ctx.fillStyle = '#ff0000'
    ctx.fillRect(320, 0, 320, 360)
    return canvas.toDataURL('image/png')
  },
  readText: async () => null,
  mediaUrl: (file: string) => ipcRenderer.invoke('studio:media-url', file),
  findGameWindow: async () => null,
  openBrowserSource: async () => true,
  closeBrowserSource: () => undefined,
  reloadBrowserSource: () => undefined,
  muteBrowserSource: () => undefined,
  onBrowserFrame: () => () => undefined,
  listOutputDevices: async () => [],
  // Stands in for the capture helper: a device at a rate other than the
  // mix's, so the player has to resample what it is handed.
  openOutputCapture: async (deviceId: string) => {
    tone.deviceId = deviceId
    return { rate: TONE_RATE, error: '' }
  },
  closeOutputCapture: () => {
    tone.deviceId = null
  },
  onOutputData: (cb: (deviceId: string, data: Uint8Array) => void) => {
    tone.listener = cb
    return () => undefined
  },
  onOutputEnd: () => () => undefined
}

const TONE_RATE = 44100
const tone: {
  deviceId: string | null
  listener: ((deviceId: string, data: Uint8Array) => void) | null
  phase: number
} = { deviceId: null, listener: null, phase: 0 }

/** A 440 Hz tone at half scale, delivered the way the helper delivers audio. */
setInterval(() => {
  if (tone.deviceId === null || !tone.listener) return
  const frames = TONE_RATE / 20
  const samples = new Float32Array(frames * 2)
  for (let i = 0; i < frames; i++) {
    const v = 0.5 * Math.sin(tone.phase)
    tone.phase += (2 * Math.PI * 440) / TONE_RATE
    samples[i * 2] = v
    samples[i * 2 + 1] = v
  }
  tone.listener(tone.deviceId, new Uint8Array(samples.buffer))
}, 50)

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** The colour at the middle of a canvas, as "r,g,b". */
const centre = (canvas: HTMLCanvasElement): string => {
  const probe = document.createElement('canvas')
  probe.width = 1
  probe.height = 1
  const ctx = probe.getContext('2d')!
  ctx.drawImage(canvas, canvas.width / 2, canvas.height / 2, 1, 1, 0, 0, 1, 1)
  return [...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)].join(',')
}

const block = (id: string, color: string): StudioConfig['scenes'][number]['sources'][number] => ({
  id,
  kind: 'color',
  name: id,
  visible: true,
  locked: false,
  opacity: 1,
  x: 0,
  y: 0,
  width: 1280,
  height: 720,
  color
})

const studio: StudioConfig = {
  ...DEFAULT_STUDIO,
  width: 1280,
  height: 720,
  fps: 30,
  audio: { channels: [] },
  scenes: [
    {
      id: 's',
      name: 'Scene',
      sources: [
        {
          id: 'bg',
          kind: 'color',
          name: 'Backdrop',
          visible: true,
          locked: false,
          opacity: 1,
          x: 0,
          y: 0,
          width: 1280,
          height: 720,
          color: '#203060'
        },
        {
          id: 'label',
          kind: 'text',
          name: 'Label',
          visible: true,
          locked: false,
          opacity: 1,
          x: 100,
          y: 100,
          width: 800,
          height: 200,
          text: 'Hydracast studio',
          color: '#ffffff'
        }
      ]
    }
  ],
  activeSceneId: 's'
}

void (async () => {
  // Imported after the bridge exists: the compositor is created on import.
  const { compositor } = await import('../src/renderer/src/studio/compositor')
  compositor.apply(studio)
  ipcRenderer.on('studio-encode', (_e: unknown, generation: number) => {
    if (generation > 0) compositor.startEncoding(generation)
    else compositor.stopEncoding()
  })

  // The mixer and studio mode, against the real audio graph and canvases.
  ipcRenderer.on('studio-probe', async () => {
    const channel = {
      ...newAudioChannel('out', 'output', { id: 'fake-device', name: 'Fake output' }),
      gate: true,
      gateThreshold: -60,
      compressor: true,
      mono: true,
      balance: 0.3,
      delayMs: 40
    }
    const live = [{ id: 's', name: 'Live', sources: [block('live', '#0000ff')] }]
    const mixed: StudioConfig = {
      ...studio,
      scenes: live,
      audio: { channels: [channel] },
      draft: {
        scenes: [
          {
            id: 's',
            name: 'Draft',
            sources: [
              block('draft', '#ff0000'),
              { ...block('folder', '#000000'), kind: 'folder' },
              { ...block('hidden', '#00ff00'), groupId: 'folder' }
            ]
          }
        ],
        activeSceneId: 's'
      }
    }
    // The folder is in front and hidden, so the green block in it must not paint.
    mixed.draft!.scenes[0].sources[1].visible = false
    compositor.apply(mixed)
    await wait(2500)
    const playing = compositor.level('out')
    const status = compositor.channelInfo('out')
    const colours = { live: centre(compositor.canvas), draft: centre(compositor.draftCanvas) }

    compositor.apply({ ...mixed, audio: { channels: [{ ...channel, muted: true }] } })
    await wait(600)
    const muted = compositor.level('out')

    compositor.apply({ ...mixed, audio: { channels: [{ ...channel, monitor: 'monitor' }] } })
    await wait(600)
    const monitored = compositor.level('out')

    compositor.apply({ ...mixed, audio: { channels: [] } })
    await wait(200)

    // ---- transitions, animations and alerts ----
    const plain: StudioConfig = {
      ...studio,
      audio: { channels: [] },
      draft: null,
      transition: { kind: 'fade', durationMs: 2400, path: '', cutMs: 0 },
      scenes: [
        { id: 'red', name: 'Red', sources: [block('r', '#ff0000')] },
        { id: 'blue', name: 'Blue', sources: [block('b', '#0000ff')] },
        {
          id: 'anim',
          name: 'Anim',
          sources: [{ ...block('g', '#00ff00'), visible: false, enter: 'fade', exit: 'none', animMs: 1000 }]
        },
        {
          id: 'alerts',
          name: 'Alerts',
          sources: [
            {
              ...block('box', '#000000'),
              kind: 'alert',
              alertKinds: ['follow'],
              duration: 2,
              template: '{name}',
              enter: 'none',
              exit: 'none',
              animMs: 100,
              color: '#ffffff',
              accentColor: '#ffff00',
              fontFamily: 'Segoe UI',
              bold: true
            }
          ]
        }
      ],
      activeSceneId: 'red'
    }
    const [r0, g0, b0] = [0, 1, 2]
    const rgb = (canvas: HTMLCanvasElement): number[] => centre(canvas).split(',').map(Number)
    // Arrive on red with a cut, so the fade under test starts from a settled frame.
    compositor.apply({ ...plain, transition: { ...plain.transition, kind: 'cut' } })
    await wait(300)
    compositor.apply({ ...plain, activeSceneId: 'blue' })
    await wait(900)
    const midFade = rgb(compositor.canvas)
    await wait(2200)
    const afterFade = rgb(compositor.canvas)

    const cut = { ...plain, transition: { ...plain.transition, kind: 'cut' as const } }
    compositor.apply({ ...cut, activeSceneId: 'red' })
    await wait(120)
    const afterCut = rgb(compositor.canvas)

    compositor.apply({ ...cut, activeSceneId: 'anim' })
    await wait(200)
    const shownScene = { ...cut.scenes[2], sources: [{ ...cut.scenes[2].sources[0], visible: true }] }
    compositor.apply({ ...cut, activeSceneId: 'anim', scenes: [cut.scenes[0], cut.scenes[1], shownScene, cut.scenes[3]] })
    await wait(450)
    const midEnter = rgb(compositor.canvas)
    await wait(900)
    const afterEnter = rgb(compositor.canvas)

    /** How much of a canvas is not black, as a fraction, and whether any of it is yellow. */
    const lit = (canvas: HTMLCanvasElement): { lit: number; yellow: boolean } => {
      const probe = document.createElement('canvas')
      probe.width = 160
      probe.height = 90
      const ctx = probe.getContext('2d')!
      ctx.drawImage(canvas, 0, 0, 160, 90)
      const data = ctx.getImageData(0, 0, 160, 90).data
      let count = 0
      let yellow = false
      for (let i = 0; i < data.length; i += 4) {
        if (data[i] + data[i + 1] + data[i + 2] > 60) count++
        if (data[i] > 150 && data[i + 1] > 150 && data[i + 2] < 90) yellow = true
      }
      return { lit: count / (160 * 90), yellow }
    }
    compositor.apply({ ...cut, activeSceneId: 'alerts' })
    await wait(300)
    const beforeAlert = lit(compositor.canvas)
    compositor.testAlert(cut.scenes[3].sources[0])
    await wait(800)
    const duringAlert = lit(compositor.canvas)
    await wait(2200)
    const afterAlert = lit(compositor.canvas)

    // ---- transform and filters ----
    const at = (canvas: HTMLCanvasElement, x: number, y: number): number[] => {
      const probe = document.createElement('canvas')
      probe.width = 1
      probe.height = 1
      const ctx = probe.getContext('2d')!
      ctx.drawImage(canvas, x, y, 1, 1, 0, 0, 1, 1)
      return [...ctx.getImageData(0, 0, 1, 1).data.slice(0, 3)]
    }
    const show = async (sources: StudioConfig['scenes'][number]['sources'], ms = 400): Promise<void> => {
      compositor.apply({ ...cut, activeSceneId: 'fx', scenes: [...cut.scenes, { id: 'fx', name: 'Fx', sources }] })
      await wait(ms)
    }
    const picture = {
      ...block('pic', '#000000'),
      kind: 'image' as const,
      path: 'halves'
    }

    // A tall bar turned on its side: lit to the left and right of centre, dark above and below.
    await show([{ ...block('bar', '#ffffff'), x: 590, y: 110, width: 100, height: 500, rotation: 90 }])
    const rotated = { side: at(compositor.canvas, 440, 360), above: at(compositor.canvas, 640, 160) }

    await show([
      {
        ...block('grey', '#ff0000'),
        filters: [{ id: 'f', kind: 'color' as const, name: 'c', enabled: true, saturation: -1 }]
      }
    ])
    const grey = at(compositor.canvas, 640, 360)

    await show([
      {
        ...block('round', '#ffffff'),
        filters: [{ id: 'f', kind: 'mask' as const, name: 'm', enabled: true, shape: 'ellipse' as const }]
      }
    ])
    const masked = { corner: at(compositor.canvas, 12, 12), centre: at(compositor.canvas, 640, 360) }

    // The picture's left half cropped away and what is left stretched over the canvas.
    await show([{ ...picture, cropLeft: 0.5, stretch: true }], 900)
    const cropped = at(compositor.canvas, 200, 360)

    // Mirrored, the red half is on the left.
    await show([{ ...picture, flipH: true }], 600)
    const flipped = at(compositor.canvas, 200, 360)

    // The green half keyed out lets the blue behind it through; the red half stays.
    await show(
      [
        block('behind', '#0000ff'),
        {
          ...picture,
          filters: [
            {
              id: 'k',
              kind: 'chroma' as const,
              name: 'k',
              enabled: true,
              keyColor: '#00ff00',
              similarity: 0.3,
              smoothness: 0.05,
              spill: 0.05
            }
          ]
        }
      ],
      900
    )
    const keyed = { left: at(compositor.canvas, 200, 360), right: at(compositor.canvas, 1000, 360) }

    // ---- an event with a look of its own, and a wait before it shows ----
    const box = {
      ...cut.scenes[3].sources[0],
      template: '{amount}',
      waitMs: 700,
      amountColor: '#00ffff',
      variants: { cheer: { amountColor: '#ff00ff', waitMs: 0 } }
    }
    const tinted = (canvas: HTMLCanvasElement): { cyan: boolean; magenta: boolean; any: boolean } => {
      const probe = document.createElement('canvas')
      probe.width = 320
      probe.height = 180
      const ctx = probe.getContext('2d')!
      ctx.drawImage(canvas, 0, 0, 320, 180)
      const data = ctx.getImageData(0, 0, 320, 180).data
      const out = { cyan: false, magenta: false, any: false }
      for (let i = 0; i < data.length; i += 4) {
        const [r, g, b] = [data[i], data[i + 1], data[i + 2]]
        if (r + g + b > 60) out.any = true
        if (r < 90 && g > 150 && b > 150) out.cyan = true
        if (r > 150 && g < 90 && b > 150) out.magenta = true
      }
      return out
    }
    await show([box], 300)
    compositor.testAlert(box, 'gift')
    await wait(350)
    const waiting = tinted(compositor.canvas)
    await wait(800)
    const shared = tinted(compositor.canvas)
    compositor.testAlert(box, 'cheer')
    await wait(400)
    const own = tinted(compositor.canvas)

    ipcRenderer.send('probe-done', {
      rotated,
      grey,
      masked,
      cropped,
      flipped,
      keyed,
      waiting,
      shared,
      own,
      midFade,
      afterFade,
      afterCut,
      midEnter,
      afterEnter,
      beforeAlert,
      duringAlert,
      afterAlert,
      channels: [r0, g0, b0],
      playing,
      muted,
      monitored,
      status: status.status,
      detail: status.detail ?? '',
      colours,
      released: tone.deviceId === null
    })
  })
  // A stinger with a tone in it, against the mix that is sent to the stream.
  ipcRenderer.on('stinger-probe', async (_e: unknown, file: string, extra: Record<string, unknown>) => {
    const scenes = [
      { id: 'one', name: 'One', sources: [block('o', '#ff0000')] },
      { id: 'two', name: 'Two', sources: [block('t', '#0000ff')] }
    ]
    const cut = { kind: 'cut' as const, durationMs: 300, path: '', cutMs: 0 }
    const base: StudioConfig = { ...studio, audio: { channels: [] }, draft: null, scenes, activeSceneId: 'one', transition: cut }
    compositor.apply(base)
    await wait(300)
    const { audio, mix } = (compositor as unknown as {
      ensureAudio(): { audio: AudioContext; mix: MediaStreamAudioDestinationNode }
    }).ensureAudio()
    const analyser = audio.createAnalyser()
    analyser.fftSize = 2048
    audio.createMediaStreamSource(mix.stream).connect(analyser)
    const buffer = new Float32Array(2048)
    /** The loudest the stream's mix gets over `ms`. */
    const loudest = async (ms: number): Promise<number> => {
      let peak = 0
      for (const end = performance.now() + ms; performance.now() < end; ) {
        analyser.getFloatTimeDomainData(buffer)
        for (const v of buffer) peak = Math.max(peak, Math.abs(v))
        await wait(20)
      }
      return peak
    }
    const before = await loudest(400)
    const transition = { kind: 'stinger' as const, durationMs: 300, path: file, cutMs: 400, ...extra }
    compositor.apply({ ...base, activeSceneId: 'two', transition })
    const during = await loudest(1200)
    const meter = compositor.level('transition')
    await wait(1600)
    const after = await loudest(400)
    compositor.apply({ ...base, activeSceneId: 'one' })
    await wait(200)
    ipcRenderer.send('stinger-done', { before, during, meter, after })
  })

  ipcRenderer.send('page-ready', {
    canvas: `${compositor.canvas.width}x${compositor.canvas.height}`
  })
})()
