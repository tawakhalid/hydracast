/**
 * The updater, against a stand-in for the site, in real Electron with the
 * real update library.
 *
 * The promises under test: an installed copy finds a newer version, fetches
 * it and holds it ready without restarting anything; an installer that does
 * not match the hash the site announced is refused; the portable build only
 * reports; and a copy that is already current stays quiet.
 *
 * Run once per mode (see package.json): the updater is one per process.
 */
import { createHash } from 'crypto'
import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import { app } from 'electron'
import { autoUpdater } from 'electron-updater'
import type { UpdateState } from '@shared/update'
import { newer, versionOf } from '@shared/update'
import { checkForUpdate, initUpdater, installUpdate, updateState } from '../src/main/updater'

const mode = process.argv[2] ?? 'install'
let failures = 0
const check = (label: string, pass: boolean, extra = ''): void => {
  if (!pass) failures++
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}${extra ? '   (' + extra + ')' : ''}`)
}

// Whatever this process calls its own version, the stand-in release is newer or older than it.
const VERSION = mode === 'current' ? '0.0.1' : '999.0.0'
const installer = Buffer.alloc(300_000, 7)
const sha512 = createHash('sha512')
  .update(mode === 'tampered' ? Buffer.from('something else') : installer)
  .digest('base64')
const yml = [
  `version: ${VERSION}`,
  'files:',
  `  - url: Hydracast-Setup-${VERSION}.exe`,
  `    sha512: ${sha512}`,
  `    size: ${installer.length}`,
  `path: Hydracast-Setup-${VERSION}.exe`,
  `sha512: ${sha512}`,
  `releaseDate: '2026-10-04T00:00:00.000Z'`,
  ''
].join('\n')

const asked: string[] = []
const server = http.createServer((req, res) => {
  asked.push(req.url ?? '')
  const url = (req.url ?? '').split('?')[0]
  if (url === '/updates/latest.yml') return void res.end(yml)
  if (url === `/updates/Hydracast-Setup-${VERSION}.exe`) return void res.end(installer)
  res.statusCode = 404
  res.end('Not found')
})

const until = async (done: () => boolean, ms = 30_000): Promise<void> => {
  const stop = Date.now() + ms
  while (!done() && Date.now() < stop) await new Promise((r) => setTimeout(r, 100))
}

async function run(): Promise<void> {
  if (mode === 'install') {
    check('a later version is newer', newer('2.0.1', '2.0.0') && newer('2.1.0', '2.0.9') && newer('3.0.0', '2.9.9') && newer('v2.0.10', '2.0.9'))
    check('the same or an earlier one is not', !newer('2.0.0', '2.0.0') && !newer('1.9.9', '2.0.0') && !newer('2.0', '2.0.0'))
    check('the version is read from a release announcement', versionOf(yml) === VERSION && versionOf('path: x.exe\n') === null && versionOf('<html>') === null)
  }

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const feed = `http://127.0.0.1:${(server.address() as { port: number }).port}/updates`
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'hydracast-update-test-'))
  const cacheName = `hydracast-updater-test-${process.pid}`
  // Stands in for the settings an installed copy carries; a copy run from source has none.
  fs.writeFileSync(path.join(work, 'dev-app-update.yml'), `provider: generic\nurl: ${feed}\nupdaterCacheDirName: ${cacheName}\n`)
  autoUpdater.forceDevUpdateConfig = true
  autoUpdater.updateConfigPath = path.join(work, 'dev-app-update.yml')

  const seen: UpdateState[] = []
  const said: string[] = []
  initUpdater({
    feed,
    canInstall: mode !== 'portable',
    now: true,
    log: (_level, message) => said.push(message),
    changed: (state) => seen.push(state)
  })
  // Nothing in a test may run an installer, least of all a made-up one.
  autoUpdater.autoInstallOnAppQuit = false

  const phases = (): string => [...new Set(seen.map((s) => s.phase))].join(' > ')
  if (mode === 'install') {
    await until(() => updateState().phase === 'ready' || updateState().phase === 'error')
    check('an installed copy finds the newer version, fetches it and holds it ready', updateState().phase === 'ready' && updateState().version === VERSION, `${phases()} ${updateState().detail ?? ''}`)
    check('going through checking and downloading on the way', phases() === 'checking > downloading > ready', phases())
    check('it asked the site for the announcement and the installer', asked.some((u) => u.startsWith('/updates/latest.yml')) && asked.includes(`/updates/Hydracast-Setup-${VERSION}.exe`), asked.join(' '))
    check('and says so in the log', said.some((m) => m.includes('is ready')), said.join(' | '))
    const before = asked.length
    await checkForUpdate()
    check('a waiting update is not fetched a second time', asked.length === before)
  } else if (mode === 'tampered') {
    await until(() => updateState().phase === 'error' || updateState().phase === 'ready')
    check('an installer that does not match the announced hash is refused', updateState().phase === 'error' && /sha512|checksum/i.test(updateState().detail ?? ''), `${phases()} ${updateState().detail ?? ''}`)
    check('and cannot be installed', installUpdate() === false)
  } else if (mode === 'portable') {
    await until(() => updateState().phase === 'available' || updateState().phase === 'error')
    check('the portable build reports the newer version', updateState().phase === 'available' && updateState().version === VERSION, `${phases()} ${updateState().detail ?? ''}`)
    check('without fetching the installer', !asked.some((u) => u.endsWith('.exe')), asked.join(' '))
    check('and has nothing to install', installUpdate() === false)
  } else {
    await until(() => seen.some((s) => s.phase === 'checking') && updateState().phase !== 'checking')
    check('a copy that is already current stays quiet', updateState().phase === 'idle' && !updateState().version && said.length === 0, `${phases()} ${said.join(' | ')}`)
  }

  server.close()
  fs.rmSync(work, { recursive: true, force: true })
  fs.rmSync(path.join(process.env.LOCALAPPDATA ?? os.tmpdir(), cacheName), { recursive: true, force: true })
}

void app.whenReady().then(async () => {
  try {
    await run()
  } catch (error) {
    failures++
    console.log('FAIL  the run threw', error)
  }
  console.log(failures ? `\n${failures} FAILED (${mode})` : `\nALL CHECKS PASSED (${mode})`)
  app.exit(failures ? 1 : 0)
})
