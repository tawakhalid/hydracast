import { spawn } from 'child_process'
import type { ChildProcessWithoutNullStreams } from 'child_process'
import { EventEmitter } from 'events'
import fs from 'fs'
import path from 'path'
import type { RecordingFormat, RecordingState, ReplaySegment } from '@shared/recording'
import {
  concatArgs,
  concatList,
  IDLE_RECORDING,
  recordArgs,
  recordingName,
  replayArgs,
  replayName,
  replaySegments
} from '@shared/recording'

const STDERR_TAIL = 12
/** How long a copy is given to finish its file before it is killed. */
const STOP_MS = 6000

/** One ffmpeg copying the stream somewhere, and its way of being stopped. */
class Copy {
  private proc: ChildProcessWithoutNullStreams | null = null
  private stopping = false
  private tail: string[] = []

  constructor(private readonly onExit: (expected: boolean, code: number | null, tail: string[]) => void) {}

  get running(): boolean {
    return this.proc !== null
  }

  start(bin: string, args: string[]): void {
    if (this.proc) return
    this.stopping = false
    this.tail = []
    const proc = spawn(bin, args, { windowsHide: true })
    this.proc = proc
    proc.stderr.setEncoding('utf-8')
    proc.stderr.on('data', (chunk: string) => {
      for (const line of chunk.split(/\r?\n/).filter((l) => l.trim())) {
        this.tail.push(line)
        if (this.tail.length > STDERR_TAIL) this.tail.shift()
      }
    })
    proc.stdin.on('error', () => undefined)
    proc.stdout.resume()
    proc.on('error', () => undefined)
    proc.on('close', (code) => {
      if (this.proc !== proc) return
      this.proc = null
      this.onExit(this.stopping, code, this.tail)
    })
  }

  /** Asks ffmpeg to finish the file, which is what makes it playable. */
  async stop(): Promise<void> {
    const proc = this.proc
    if (!proc) return
    this.stopping = true
    try {
      proc.stdin.write('q')
    } catch {
      /* the pipe may already be closed */
    }
    const closed = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), STOP_MS)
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

  kill(): void {
    this.stopping = true
    this.proc?.kill()
    this.proc = null
  }
}

function run(bin: string, args: string[]): Promise<{ code: number | null; tail: string }> {
  return new Promise((resolve) => {
    const proc = spawn(bin, args, { windowsHide: true })
    let tail = ''
    proc.stderr.setEncoding('utf-8')
    proc.stderr.on('data', (chunk: string) => {
      tail = (tail + chunk).slice(-600)
    })
    proc.on('error', (err) => resolve({ code: -1, tail: err.message }))
    proc.on('close', (code) => resolve({ code, tail }))
  })
}

export interface RecorderSetup {
  ffmpeg: string
  /** The local ingest, which is what gets recorded. */
  sourceUrl: string
  folder: string
  format: RecordingFormat
  replaySeconds: number
}

/**
 * Records the stream to a file and keeps the replay buffer.
 *
 * Emits `log(level, message)`, `change()` whenever its state does, and
 * `saved(file, kind)` when a recording or a replay is complete.
 *
 * The ingest drops for a moment whenever the encoder behind it restarts. A
 * copy that loses its source ends its file and, if it is still wanted, carries
 * on in a new one - a recording in parts is better than one that silently
 * stopped an hour ago.
 */
export class Recorder extends EventEmitter {
  private setup: RecorderSetup | null = null
  private wantRecording = false
  private wantReplay = false
  private file = ''
  private startedAt: number | null = null
  private part = 1
  private recordingBegan: Date | null = null
  private error = ''
  private replayDir = ''
  private retry: { record: NodeJS.Timeout | null; replay: NodeJS.Timeout | null } = { record: null, replay: null }
  private failures = { record: 0, replay: 0 }

  private recorder = new Copy((expected, code, tail) => this.recordingEnded(expected, code, tail))
  private replay = new Copy((expected, code, tail) => this.replayEnded(expected, code, tail))

  constructor(private readonly tempDir: string) {
    super()
  }

  get state(): RecordingState {
    return {
      ...IDLE_RECORDING,
      recording: this.wantRecording,
      file: this.wantRecording ? this.file : '',
      recordingStartedAt: this.wantRecording ? this.startedAt : null,
      replayActive: this.wantReplay,
      error: this.error
    }
  }

  /** True while either output needs the stream to be there. */
  get busy(): boolean {
    return this.wantRecording || this.wantReplay
  }

  private changed(): void {
    this.emit('change')
  }

  private fail(message: string): void {
    this.error = message
    this.emit('log', 'error', message)
    this.changed()
  }

  /* ----------------------------------------------------------- recording ---*/

  startRecording(setup: RecorderSetup): boolean {
    if (this.wantRecording) return true
    try {
      fs.mkdirSync(setup.folder, { recursive: true })
    } catch (err) {
      this.fail(`Cannot record to ${setup.folder}: ${(err as Error).message}`)
      return false
    }
    this.setup = setup
    this.wantRecording = true
    this.error = ''
    this.part = 1
    this.failures.record = 0
    this.recordingBegan = new Date()
    this.startedAt = Date.now()
    this.beginFile()
    this.changed()
    return true
  }

  private beginFile(): void {
    const setup = this.setup
    if (!setup || !this.wantRecording || !this.recordingBegan) return
    this.file = path.join(setup.folder, recordingName(this.recordingBegan, setup.format, this.part))
    this.emit('log', 'info', `Recording to ${this.file}`)
    this.recorder.start(setup.ffmpeg, recordArgs(setup.sourceUrl, this.file, setup.format))
  }

  private recordingEnded(expected: boolean, code: number | null, tail: string[]): void {
    const file = this.file
    const kept = fs.existsSync(file) && fs.statSync(file).size > 0
    if (kept) this.emit('saved', file, 'recording')
    if (expected || !this.wantRecording) return

    this.failures.record = kept ? 0 : this.failures.record + 1
    if (this.failures.record >= 5) {
      this.wantRecording = false
      for (const line of tail) this.emit('log', 'error', `ffmpeg | ${line}`)
      this.fail('Recording stopped: the stream could not be read')
      return
    }
    this.emit('log', 'warn', `The recording lost the stream (ffmpeg exit ${code}) - carrying on in a new file`)
    if (kept) this.part += 1
    this.retry.record = setTimeout(() => {
      this.retry.record = null
      this.beginFile()
    }, 1500)
  }

  async stopRecording(): Promise<void> {
    if (!this.wantRecording) return
    this.wantRecording = false
    if (this.retry.record) clearTimeout(this.retry.record)
    this.retry.record = null
    this.changed()
    await this.recorder.stop()
    this.emit('log', 'info', 'Recording stopped')
    this.changed()
  }

  /* --------------------------------------------------------------- replay ---*/

  startReplay(setup: RecorderSetup): boolean {
    if (this.wantReplay) return true
    this.setup = setup
    this.replayDir = path.join(this.tempDir, 'replay')
    try {
      fs.rmSync(this.replayDir, { recursive: true, force: true })
      fs.mkdirSync(this.replayDir, { recursive: true })
    } catch (err) {
      this.fail(`The replay buffer could not start: ${(err as Error).message}`)
      return false
    }
    this.wantReplay = true
    this.error = ''
    this.failures.replay = 0
    this.beginReplay()
    this.emit('log', 'info', `Replay buffer on - keeping the last ${setup.replaySeconds} seconds`)
    this.changed()
    return true
  }

  private beginReplay(): void {
    const setup = this.setup
    if (!setup || !this.wantReplay) return
    this.replay.start(
      setup.ffmpeg,
      replayArgs(setup.sourceUrl, path.join(this.replayDir, 'piece%04d.ts'), setup.replaySeconds)
    )
  }

  private replayEnded(expected: boolean, _code: number | null, tail: string[]): void {
    if (expected || !this.wantReplay) return
    this.failures.replay += 1
    if (this.failures.replay >= 5) {
      this.wantReplay = false
      for (const line of tail) this.emit('log', 'error', `ffmpeg | ${line}`)
      this.fail('The replay buffer stopped: the stream could not be read')
      return
    }
    this.retry.replay = setTimeout(() => {
      this.retry.replay = null
      this.beginReplay()
    }, 1500)
  }

  async stopReplay(): Promise<void> {
    if (!this.wantReplay) return
    this.wantReplay = false
    if (this.retry.replay) clearTimeout(this.retry.replay)
    this.retry.replay = null
    this.changed()
    await this.replay.stop()
    fs.rmSync(this.replayDir, { recursive: true, force: true })
    this.emit('log', 'info', 'Replay buffer off')
    this.changed()
  }

  /** Writes what the buffer holds to a file of its own. Returns the file, or null. */
  async saveReplay(): Promise<string | null> {
    const setup = this.setup
    if (!setup || !this.wantReplay) {
      this.fail('The replay buffer is not running')
      return null
    }
    let pieces: ReplaySegment[]
    try {
      pieces = replaySegments(
        fs
          .readdirSync(this.replayDir)
          .filter((name) => name.endsWith('.ts'))
          .map((name) => {
            const file = path.join(this.replayDir, name)
            const stat = fs.statSync(file)
            return { file, modified: stat.mtimeMs, size: stat.size }
          }),
        setup.replaySeconds
      )
    } catch {
      pieces = []
    }
    if (!pieces.length) {
      this.fail('Nothing to save yet - the replay buffer has only just started')
      return null
    }
    // Copied first: the buffer keeps turning, and would overwrite the oldest
    // piece while it was being read.
    const work = path.join(this.tempDir, `replay-save-${Date.now()}`)
    try {
      fs.mkdirSync(work, { recursive: true })
      fs.mkdirSync(setup.folder, { recursive: true })
      const copies = pieces.map((piece, i) => {
        const copy = path.join(work, `${String(i).padStart(4, '0')}.ts`)
        fs.copyFileSync(piece.file, copy)
        return copy
      })
      const list = path.join(work, 'list.txt')
      fs.writeFileSync(list, concatList(copies), 'utf-8')
      const out = path.join(setup.folder, replayName(new Date(), setup.format))
      const format = setup.format === 'flv' ? 'mp4' : setup.format
      const result = await run(setup.ffmpeg, concatArgs(list, out, format))
      if (result.code !== 0 || !fs.existsSync(out)) {
        this.fail(`The replay could not be saved: ${result.tail.trim().split(/\r?\n/).pop() ?? 'ffmpeg failed'}`)
        return null
      }
      this.error = ''
      this.emit('log', 'success', `Replay saved to ${out}`)
      this.emit('saved', out, 'replay')
      this.changed()
      return out
    } catch (err) {
      this.fail(`The replay could not be saved: ${(err as Error).message}`)
      return null
    } finally {
      fs.rmSync(work, { recursive: true, force: true })
    }
  }

  dispose(): void {
    this.wantRecording = false
    this.wantReplay = false
    if (this.retry.record) clearTimeout(this.retry.record)
    if (this.retry.replay) clearTimeout(this.retry.replay)
    this.recorder.kill()
    this.replay.kill()
  }
}
