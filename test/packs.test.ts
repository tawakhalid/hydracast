/**
 * A pack on disk: written with its files inside, read back, and its files
 * written out again - against real files, because the part that matters is
 * where an untrusted file is allowed to put things.
 */
import fs from 'fs'
import os from 'os'
import path from 'path'
import { installPackFiles, openPack, writePack } from '../src/main/packs'
import { buildPack, installPack } from '../src/shared/pack'
import { addSource, DEFAULT_STUDIO } from '../src/shared/studio'
import type { SceneSource, StudioConfig } from '../src/shared/studio'

let failures = 0
const check = (label: string, pass: boolean, extra = ''): void => {
  if (!pass) failures++
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}${extra ? '   (' + extra + ')' : ''}`)
}

const source = (id: string, patch: Partial<SceneSource>): SceneSource => ({
  id,
  kind: 'color',
  name: id,
  visible: true,
  locked: false,
  opacity: 1,
  x: 0,
  y: 0,
  width: 100,
  height: 100,
  ...patch
})

void (async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hydracast-packs-'))
  const art = path.join(root, 'art')
  fs.mkdirSync(art)
  const logo = path.join(art, 'logo.png')
  const ding = path.join(art, 'ding.mp3')
  const script = path.join(art, 'run.exe')
  fs.writeFileSync(logo, Buffer.from([1, 2, 3, 4, 5]))
  fs.writeFileSync(ding, Buffer.from('sound'))
  fs.writeFileSync(script, Buffer.from('MZ'))

  const sceneId = DEFAULT_STUDIO.activeSceneId
  let studio: StudioConfig = structuredClone(DEFAULT_STUDIO)
  studio = addSource(studio, sceneId, source('logo', { kind: 'image', path: logo }))
  studio = addSource(studio, sceneId, source('alert', { kind: 'alert', soundPath: ding }))
  studio = addSource(studio, sceneId, source('gone', { kind: 'image', path: path.join(art, 'moved.png') }))
  studio = addSource(studio, sceneId, source('exe', { kind: 'image', path: script }))

  const built = buildPack(studio, [sceneId], { name: 'Neon: v1/2', author: 'Ada', description: 'd' }, false)
  const target = path.join(root, 'out')
  const { missing } = await writePack(target, built.pack, built.files)
  const file = `${target}.hydrapack`
  check('the pack is written with its extension', fs.existsSync(file))
  check('a file that has gone is reported, not fatal', missing.includes('moved.png'), missing.join(','))
  check('a file that is not media is not packed', missing.includes('run.exe'))
  const text = fs.readFileSync(file, 'utf-8')
  check('nothing in the pack says where its files were', !text.includes(art.replace(/\\/g, '\\\\')) && !text.includes(art))

  const opened = await openPack(file)
  check('an opened pack is described without its files\' contents', Object.values(opened.pack.assets).every((a) => a.data === undefined))
  check('and keeps its name and author', opened.pack.name === 'Neon: v1/2' && opened.pack.author === 'Ada')

  const store = path.join(root, 'installed')
  const paths = await installPackFiles(opened.ticket, store)
  const written = Object.values(paths)
  check('its files are written out', written.length === 2, String(written.length))
  check('with their contents intact', written.some((p) => fs.readFileSync(p).equals(Buffer.from([1, 2, 3, 4, 5]))))
  check('all inside the folder given', written.every((p) => path.resolve(p).startsWith(path.resolve(store) + path.sep)))
  check(
    'in a folder whose name is safe on disk',
    fs.readdirSync(store).every((d) => /^[\w\- ]+$/.test(d)),
    fs.readdirSync(store).join(',')
  )
  let second = ''
  await installPackFiles(opened.ticket, store).catch((err: Error) => (second = err.message))
  check('a pack is installed once per opening', second.length > 0)

  const installed = installPack(structuredClone(DEFAULT_STUDIO), opened.pack, paths, () => `id-${Math.random()}`, false)
  const sources = installed.scenes[1].sources
  check('an installed image points at its written file', fs.existsSync(sources.find((s) => s.name === 'logo')!.path!))
  check('an installed sound points at its written file', fs.existsSync(sources.find((s) => s.name === 'alert')!.soundPath!))
  check('a source whose file never made it is left empty', sources.find((s) => s.name === 'gone')!.path === '')

  // A pack someone has edited by hand to climb out of its folder.
  const hostile = JSON.parse(text)
  hostile.assets = {
    a1: { name: '..\\..\\..\\evil.png', data: Buffer.from('x').toString('base64') },
    a2: { name: 'C:\\Windows\\System32\\drivers\\etc\\hosts.png', data: Buffer.from('y').toString('base64') },
    a3: { name: 'payload.exe', data: Buffer.from('MZ').toString('base64') },
    a4: { name: 'startup.bat.png', data: Buffer.from('z').toString('base64') }
  }
  const bad = path.join(root, 'bad.hydrapack')
  fs.writeFileSync(bad, JSON.stringify(hostile))
  const jail = path.join(root, 'jail')
  const badPaths = await installPackFiles((await openPack(bad)).ticket, jail)
  const all = Object.values(badPaths)
  check('a name with ..\\ in it cannot leave the folder', all.every((p) => path.resolve(p).startsWith(path.resolve(jail) + path.sep)), all.join(' | '))
  check('nothing was written beside the folder', !fs.existsSync(path.join(root, 'evil.png')))
  check('a program is never written out', !all.some((p) => p.toLowerCase().endsWith('.exe')) && !badPaths.a3)
  check('every file written is one a source can show', all.every((p) => /\.(png)$/i.test(p)))

  const junk = path.join(root, 'junk.hydrapack')
  fs.writeFileSync(junk, 'not json')
  let refused = ''
  await openPack(junk).catch((err: Error) => (refused = err.message))
  check('a file that is not a pack is refused in words', refused.includes('not a Hydracast pack'), refused)

  fs.rmSync(root, { recursive: true, force: true })
  console.log(failures ? `\n${failures} FAILED` : '\nALL CHECKS PASSED')
  process.exit(failures ? 1 : 0)
})()
