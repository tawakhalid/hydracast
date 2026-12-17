/**
 * The audio helper's side of the mixer: what may be handed to PowerShell to
 * capture, and how the running programs it lists are read.
 *
 * Every capture id reaches a command line, so anything that is not a device
 * id, a program file or a window handle has to be refused before it does.
 */
import { isCaptureId, parseApps } from '../src/main/loopback'

let failures = 0
const check = (label: string, pass: boolean, extra = ''): void => {
  if (!pass) failures++
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}${extra ? '   (' + extra + ')' : ''}`)
}

check('the default output and a device id may be captured', isCaptureId('') && isCaptureId('{0.0.0.00000000}.{a1b2c3d4-0000-1111-2222-333344445555}'))
check('so may a program', isCaptureId('app:Discord.exe') && isCaptureId('app:Riot Client.exe'))
check('and the owner of a window', isCaptureId('window:1312456'))
check('a program must be a program file', !isCaptureId('app:Discord') && !isCaptureId('app:') && !isCaptureId('app:..\\evil.exe'))
check('with nothing that reaches past the command line', !isCaptureId('app:a.exe" -Command x') && !isCaptureId('app:a\r\n.exe'))
check('a window must be a handle', !isCaptureId('window:') && !isCaptureId('window:12;3') && !isCaptureId('window:abc'))
check('nothing may pass for one of PowerShell\'s own switches', !isCaptureId('-Command') && !isCaptureId('{x}"'))

const apps = parseApps(
  [
    'Spotify.exe\t1\tSpotify',
    'msedge.exe\t2\tMicrosoft Edge',
    'notepad.exe\t0\t',
    'MSEDGE.EXE\t1\tDuplicate',
    'garbage line',
    'nope\t2\tNot a program',
    ''
  ].join('\r\n')
)
check('programs playing now come first, then by name', apps.map((a) => a.exe).join('|') === 'msedge.exe|Spotify.exe|notepad.exe', apps.map((a) => a.exe).join('|'))
check('a program without a product name is called by its file', apps.find((a) => a.exe === 'notepad.exe')?.name === 'notepad')
check('each program is listed once, whatever its case', apps.filter((a) => a.exe.toLowerCase() === 'msedge.exe').length === 1)
check('and lines that are not programs are left out', !apps.some((a) => a.exe === 'nope'))
check('nothing listed is nothing', parseApps('').length === 0)

console.log(failures ? `\n${failures} FAILED` : '\nALL CHECKS PASSED')
process.exit(failures ? 1 : 0)
