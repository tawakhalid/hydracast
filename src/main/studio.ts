import { ChildProcessWithoutNullStreams, spawn } from 'child_process'
import { EventEmitter } from 'events'
import type { AppSettings, EncoderKind } from '@shared/types'
import type { StudioConfig } from '@shared/studio'
import { encoderArgs, resolveFfmpeg } from './relay'

/** Lines of ffmpeg stderr kept to explain an unexpected exit. */
const STDERR_TAIL = 20
/**
 * How much unsent media may queue for ffmpeg before the feed is given up on.
 * A healthy encoder drains its pipe continuously, so reaching this means it has
 * stalled, and buffering further would only grow memory behind a dead stream.
 */
const MAX_BACKLOG_BYTES = 64 * 1024 * 1024

const HARDWARE_ENCODERS = ['h264_nvenc', 'h264_qsv', 'h264_amf']

function namedEncoder(kind: EncoderKind): string | null {
  switch (kind) {
    case 'nvenc':
      return 'h264_nvenc'
    case 'qsv':
      return 'h264_qsv'
    case 'amf':
      return 'h264_amf'
    case 'x264':
      return 'libx264'
    default:
      return null
  }
}

/** Encodes a few frames for real; the only honest test of a hardware encoder. */
function encoderWorks(bin: string, encoder: string): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    const done = (ok: boolean): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(ok)
    }
    const proc = spawn(
      bin,
      [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=c=black:s=1280x720:r=30',
        '-frames:v',
        '8',
        '-c:v',
        encoder,
        '-f',
        'null',
        '-'
      ],
      { windowsHide: true }
    )
    const timer = setTimeout(() => {
      proc.kill('SIGKILL')
      done(false)
    }, 8000)
    proc.on('error', () => done(false))
    proc.on('close', (code) => done(code === 0))
  })
}

const probes = new Map<string, Promise<string>>()

/**
 * Picks the encoder the studio feed will use.
 *
 * `auto` is resolved by trying each hardware encoder against the actual GPU
 * rather than by checking what ffmpeg was compiled with: every build lists
 * NVENC, QuickSync and AMF, but only the one matching the installed card can
 * open. The result is cached per ffmpeg binary because the answer cannot change
 * while the app is running.
 */
export function resolveFeedEncoder(settings: AppSettings, kind: EncoderKind): Promise<string> {
  const named = namedEncoder(kind)
  if (named) return Promise.resolve(named)

  const bin = resolveFfmpeg(settings)
  let probe = probes.get(bin)
  if (!probe) {
    probe = (async () => {
      for (const encoder of HARDWARE_ENCODERS) {
        if (await encoderWorks(bin, encoder)) return encoder
      }
      return 'libx264'
    })()
    probes.set(bin, probe)
  }
  return probe
}

/**
 * Builds the ffmpeg command that turns the studio's recording into the stream.
 *
 * The renderer hands over a Matroska stream on stdin, recorded at a generous
 * bitrate. It is re-encoded here rather than forwarded because a browser
 * recorder offers no control over keyframe spacing or rate control, and the
 * platforms insist on both - a keyframe every two seconds at a flat bitrate.
 */
export function buildFeedArgs(studio: StudioConfig, encoder: string, target: string): string[] {
  const fps = Math.max(1, Math.round(studio.fps))
  const bitrate = Math.max(300, Math.round(studio.videoBitrate))
  const gop = fps * 2

  return [
    '-hide_banner',
    '-loglevel',
    'warning',
    '-fflags',
    '+genpts',
    // The stream is live and its header names every track, so there is nothing
    // to gain from the default five-second analysis and a visible delay to lose.
    '-analyzeduration',
    '1000000',
    '-probesize',
    '1000000',
    '-f',
    'matroska',
    '-i',
    'pipe:0',
    // The canvas only produces a frame when something changed and can run a
    // little fast or slow; the fps filter turns that into the constant rate the
    // keyframe interval is counted against.
    '-vf',
    `fps=${fps},scale=${studio.width}:${studio.height},format=yuv420p`,
    ...encoderArgs(encoder, bitrate, bitrate * 2, gop),
    // Only NVENC can be pointed at one of several cards from the same maker.
    ...(encoder === 'h264_nvenc' && studio.encoderDevice ? ['-gpu', String(studio.encoderDevice)] : []),
    // Closes the small gaps a browser recorder leaves in silent audio, which
    // would otherwise drift the sound against the picture over a long stream.
    '-af',
    'aresample=async=1:first_pts=0',
    '-c:a',
    'aac',
    '-b:a',
    `${Math.max(32, Math.round(studio.audioBitrate))}k`,
    '-ar',
    '48000',
    '-ac',
    '2',
    '-f',
    'flv',
    '-flvflags',
    'no_duration_filesize',
    target
  ]
}

/**
 * The studio's encoder process.
 *
 * Emits `log(level, message)` and `exit(expected)`. It does not restart itself:
 * a restart needs a fresh recording from the renderer, because a Matroska
 * stream joined mid-way has no header, so the owner coordinates both ends.
 */
export class StudioFeed extends EventEmitter {
  private proc: ChildProcessWithoutNullStreams | null = null
  private stopping = false
  private stderrTail: string[] = []

  get running(): boolean {
    return this.proc !== null
  }

  start(bin: string, args: string[]): void {
    if (this.proc) return
    this.stopping = false
    this.stderrTail = []

    const proc = spawn(bin, args, { windowsHide: true })
    this.proc = proc

    proc.stderr.setEncoding('utf-8')
    proc.stderr.on('data', (chunk: string) => {
      for (const line of chunk.split(/\r?\n/).filter((l) => l.trim())) {
        this.stderrTail.push(line)
        if (this.stderrTail.length > STDERR_TAIL) this.stderrTail.shift()
      }
    })
    // ffmpeg closing its end of the pipe surfaces here before `close` does;
    // without a listener it would be an unhandled error.
    proc.stdin.on('error', () => undefined)
    proc.stdout.resume()

    proc.on('error', (err) => {
      this.emit('log', 'error', `Could not launch the studio encoder: ${err.message}`)
    })
    proc.on('close', (code) => {
      if (this.proc !== proc) return
      this.proc = null
      const expected = this.stopping
      if (!expected) {
        this.emit('log', 'error', `Studio encoder exited unexpectedly (ffmpeg exit ${code})`)
        for (const line of this.stderrTail) this.emit('log', 'error', `ffmpeg | ${line}`)
      }
      this.emit('exit', expected)
    })
  }

  /** Hands one piece of the recording to ffmpeg. */
  write(chunk: Buffer): void {
    const proc = this.proc
    if (!proc || this.stopping || !proc.stdin.writable) return
    if (proc.stdin.writableLength > MAX_BACKLOG_BYTES) {
      this.emit('log', 'error', 'Studio encoder stopped accepting video - restarting it')
      proc.kill('SIGKILL')
      return
    }
    proc.stdin.write(chunk)
  }

  async stop(): Promise<void> {
    const proc = this.proc
    if (!proc) return
    this.stopping = true
    // End of input is ffmpeg's cue to flush and close the RTMP session cleanly.
    try {
      proc.stdin.end()
    } catch {
      /* the pipe may already be closed */
    }
    const closed = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), 2500)
      proc.once('close', () => {
        clearTimeout(timer)
        resolve(true)
      })
    })
    if (!closed) {
      try {
        proc.kill('SIGKILL')
      } catch {
        /* nothing else to do */
      }
    }
  }

  dispose(): void {
    this.stopping = true
    this.proc?.kill()
    this.proc = null
  }
}
