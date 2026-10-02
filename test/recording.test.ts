/**
 * Recording, the replay buffer and hotkeys: the parts with no process in them.
 *
 * The ffmpeg arguments matter more than they look. A recording that cannot be
 * opened after a crash, or a replay stitched from pieces in the wrong order,
 * is only found out after the moment it was for has gone.
 */
import {
  acceleratorOf,
  concatArgs,
  concatList,
  ensureHotkeys,
  ensureRecording,
  recordArgs,
  recordingName,
  replayArgs,
  replayName,
  replaySegmentCount,
  replaySegments,
  stamp
} from '../src/shared/recording'

let failures = 0
const check = (label: string, pass: boolean, extra = ''): void => {
  if (!pass) failures++
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}${extra ? '   (' + extra + ')' : ''}`)
}

const when = new Date(2026, 9, 2, 19, 4, 5)
check('a file is named for when it began, in an order that sorts', stamp(when) === '2026-10-02 19-04-05')
check('a recording takes the chosen format', recordingName(when, 'mkv') === '2026-10-02 19-04-05.mkv')
check('a recording that had to carry on says which part it is', recordingName(when, 'mp4', 3) === '2026-10-02 19-04-05 part 3.mp4')
check('a replay is named as one', replayName(when, 'mov') === 'Replay 2026-10-02 19-04-05.mov')
check('a replay cannot be FLV, so it is MP4', replayName(when, 'flv').endsWith('.mp4'))

const rec = recordArgs('rtmp://127.0.0.1/live/k', 'C:\\v\\a.mkv', 'mkv').join(' ')
check('a recording copies the stream rather than encoding it again', rec.includes('-c copy') && !rec.includes('libx264'))
check('it reads the local ingest and writes the file', rec.includes('-i rtmp://127.0.0.1/live/k') && rec.endsWith('C:\\v\\a.mkv'))
check('MKV is written as Matroska', rec.includes('-f matroska'))
const mp4 = recordArgs('rtmp://x', 'a.mp4', 'mp4').join(' ')
check('MP4 is written in fragments, so a crash leaves a file that opens', mp4.includes('frag_keyframe') && mp4.includes('empty_moov'))
check('it gives up on a stream that has gone rather than waiting for ever', rec.includes('-rw_timeout'))

check('the buffer keeps enough pieces for its length, and spare', replaySegmentCount(30) === 17 && replaySegmentCount(5) === 5)
const ring = replayArgs('rtmp://x', 'D:\\t\\piece%04d.ts', 30).join(' ')
check('the replay buffer is a ring of short pieces', ring.includes('-f segment') && ring.includes('-segment_wrap 17') && ring.includes('-segment_time 2'))
check('its pieces are MPEG-TS, which can be joined mid-stream', ring.includes('-segment_format mpegts'))

// The names wrap, so the newest piece can have the lowest number.
const pieces = [
  { file: 'piece0000.ts', modified: 9000, size: 10 },
  { file: 'piece0001.ts', modified: 3000, size: 10 },
  { file: 'piece0002.ts', modified: 5000, size: 10 },
  { file: 'piece0003.ts', modified: 7000, size: 10 },
  { file: 'piece0004.ts', modified: 8000, size: 0 }
]
const kept = replaySegments(pieces, 4).map((p) => p.file)
check('a replay is its newest pieces, oldest first, by when they were written', kept.join() === 'piece0002.ts,piece0003.ts,piece0000.ts', kept.join())
check('an empty piece is left out', !replaySegments(pieces, 600).some((p) => p.size === 0))
check('a short buffer still has something to save', replaySegments(pieces.slice(0, 1), 30).length === 1)

check('the list of pieces is written the way ffmpeg reads it', concatList(['C:\\t\\0000.ts', "C:\\it's\\1.ts"]) === "file 'C:/t/0000.ts'\nfile 'C:/it'\\''s/1.ts'\n")
const join = concatArgs('list.txt', 'out.mp4', 'mp4').join(' ')
check('pieces are joined without encoding again', join.includes('-f concat') && join.includes('-c copy'))
check('joining into MP4 fixes up the audio headers', join.includes('aac_adtstoasc') && !concatArgs('l', 'o.mkv', 'mkv').join(' ').includes('aac_adtstoasc'))

const settings = ensureRecording({ format: 'avi' as never, replaySeconds: 99999, folder: 5 as never, recordWithStream: 1 as never })
check('recording settings are brought into range', settings.format === 'mkv' && settings.replaySeconds === 600 && settings.folder === '' && settings.recordWithStream === true)
check('missing recording settings get the defaults', ensureRecording(undefined).replaySeconds === 30 && !ensureRecording(undefined).replayWithStream)

const key = (code: string, mods: Partial<Record<'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey', boolean>> = {}): string | null =>
  acceleratorOf({ key: '', code, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...mods })
check('a function key works alone', key('F9') === 'F9')
check('modifiers come first, in a fixed order', key('KeyR', { shiftKey: true, ctrlKey: true }) === 'Ctrl+Shift+R')
check('a bare letter is refused: it would be taken from every program', key('KeyR') === null && key('KeyR', { shiftKey: true }) === null)
check('a number-pad key works alone', key('Numpad5') === 'num5')
check('a modifier by itself is not a hotkey yet', key('ControlLeft', { ctrlKey: true }) === null)
check('named keys are spelled the way Electron spells them', key('ArrowUp', { altKey: true }) === 'Alt+Up' && key('Enter', { ctrlKey: true }) === 'Ctrl+Return')

const saved = ensureHotkeys({ record: 'Ctrl+Shift+R', live: 'F9', bad: 5, 'scene:abc-1': 'Alt+1', 'x y': 'F1', odd: 'Banana+R' })
check('saved hotkeys keep what looks like a hotkey', saved.record === 'Ctrl+Shift+R' && saved.live === 'F9' && saved['scene:abc-1'] === 'Alt+1')
check('and drop what does not', !('bad' in saved) && !('x y' in saved) && !('odd' in saved))
check('no hotkeys is an empty set, not an error', Object.keys(ensureHotkeys(null)).length === 0)

console.log(failures ? `\n${failures} FAILED` : '\nALL CHECKS PASSED')
process.exit(failures ? 1 : 0)
