/**
 * Which graphics cards the PC has, and which one the stream is encoded on.
 */
import { parseAdapters } from '../src/main/gpus'
import { buildFeedArgs } from '../src/main/studio'
import { ensureStudio } from '../src/shared/studio'

let failures = 0
const check = (label: string, pass: boolean, extra = ''): void => {
  if (!pass) failures++
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}${extra ? '   (' + extra + ')' : ''}`)
}

// A gaming PC with graphics in the processor, a virtual display and a second NVIDIA card.
const listing = [
  'AMD Radeon(TM) Graphics\tPCI\\VEN_1002&DEV_13C0&SUBSYS_88771043&REV_C2\\4&1EBE6A9C&0&0041',
  'NVIDIA GeForce RTX 4070 SUPER\tPCI\\VEN_10DE&DEV_2783&SUBSYS_51371462&REV_A1\\4&1BABDF5B&0&0009',
  'Parsec Virtual Display Adapter\tROOT\\DISPLAY\\0000',
  'Microsoft Remote Display Adapter\tSWD\\REMOTEDISPLAYENUM\\RdpIdd_IndirectDisplay&SessionId_0002',
  'NVIDIA GeForce GTX 1650\tPCI\\VEN_10DE&DEV_1F82&SUBSYS_00000000&REV_A1\\4&2&0&0010',
  'Intel(R) Arc(TM) A380 Graphics\tPCI\\VEN_8086&DEV_56A5&SUBSYS_1&REV_05\\3&1&0&10',
  '',
  'Something with no id'
].join('\r\n')
const cards = parseAdapters(listing)

check('real cards are listed by the names Windows gives them', cards.map((c) => c.name).join('|') === 'AMD Radeon(TM) Graphics|NVIDIA GeForce RTX 4070 SUPER|NVIDIA GeForce GTX 1650|Intel(R) Arc(TM) A380 Graphics', cards.map((c) => c.name).join('|'))
check('virtual and remote display adapters are not', !cards.some((c) => /Parsec|Remote|no id/.test(c.name)))
check('each card is given its maker\'s encoder', cards.map((c) => c.encoder).join() === 'amf,nvenc,nvenc,qsv', cards.map((c) => c.encoder).join())
check('two cards of one make are told apart by their order', cards.filter((c) => c.vendor === 'nvidia').map((c) => c.index).join() === '0,1')
check('a PC whose cards cannot be read has none', parseAdapters('').length === 0 && parseAdapters('garbage').length === 0)

const studio = ensureStudio({ encoder: 'nvenc', encoderDevice: 1 }, true)
const second = buildFeedArgs(studio, 'h264_nvenc', 'rtmp://127.0.0.1/live/k').join(' ')
check('encoding on the second NVIDIA card names it to the encoder', second.includes('-c:v h264_nvenc') && second.includes('-gpu 1'), second)
const first = buildFeedArgs(ensureStudio({ encoder: 'nvenc' }, true), 'h264_nvenc', 'rtmp://127.0.0.1/live/k').join(' ')
check('the first card needs no naming', !first.includes('-gpu'))
const amd = buildFeedArgs(ensureStudio({ encoder: 'amf', encoderDevice: 1 }, true), 'h264_amf', 'rtmp://127.0.0.1/live/k').join(' ')
check('and other encoders are never passed a card number they do not understand', amd.includes('-c:v h264_amf') && !amd.includes('-gpu'))
check('a saved card number that is nonsense is put right', ensureStudio({ encoderDevice: -3 } as never, true).encoderDevice === 0 && ensureStudio({ encoderDevice: 99 } as never, true).encoderDevice === 7)

console.log(failures ? `\n${failures} FAILED` : '\nALL CHECKS PASSED')
process.exit(failures ? 1 : 0)
