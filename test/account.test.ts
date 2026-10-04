/**
 * The account side of the app: the vault that holds purchased packs, the
 * licences that open it, and the backup of scenes that keeps trying.
 *
 * What is being protected is someone else's paid work, so most of this is
 * about the ways a pack must NOT open.
 */
import crypto from 'crypto'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { Account } from '../src/main/account'
import { closeVault, readImage, readText, serveMedia, setVaultReader } from '../src/main/media'
import { Vault, verifyLicence } from '../src/main/vault'
import type { Holder, KeySeal } from '../src/main/vault'
import { buildPack, installPack, readPack } from '../src/shared/pack'
import type { Pack } from '../src/shared/pack'
import { isVaultPath, parseVaultPath, vaultPath } from '../src/shared/site'
import { addSource, DEFAULT_STUDIO, ensureStudio, forgetStinger, keepStinger, pickStinger } from '../src/shared/studio'
import type { SceneSource } from '../src/shared/studio'

let failures = 0
const check = (label: string, pass: boolean, extra = ''): void => {
  if (!pass) failures++
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}${extra ? '   (' + extra + ')' : ''}`)
}
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const throws = (fn: () => unknown): string => {
  try {
    fn()
    return ''
  } catch (err) {
    return (err as Error).message
  }
}

const keys = crypto.generateKeyPairSync('ed25519')
const publicKey = keys.publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
const forger = crypto.generateKeyPairSync('ed25519')
const PACK = '11111111-2222-3333-4444-555555555555'
const DAY = 86400_000

const sign = (statement: object, key = keys.privateKey): { licence: string; signature: string } => {
  const licence = JSON.stringify(statement)
  return { licence, signature: crypto.sign(null, Buffer.from(licence), key).toString('base64') }
}
const licenceFor = (extra: object = {}): { licence: string; signature: string } =>
  sign({ v: 1, user: 'ada', pack: PACK, device: 'pc-1', issued: 1000, expires: 1000 + 7 * DAY, ...extra })

/** Stands in for Windows sealing a key to one user on one PC. */
const sealOf = (machine: number): KeySeal => ({
  seal: (key) => Buffer.from(key.map((b) => b ^ machine)),
  unseal: (sealed) => Buffer.from(sealed.map((b) => b ^ machine))
})

const picture = Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 8, 7, 6, 5])
const pack: Pack = readPack({
  format: 'hydracast-pack',
  version: 1,
  name: 'Neon Pro',
  author: 'Sela',
  description: '',
  canvas: { width: 1920, height: 1080 },
  scenes: [{ id: 's', name: 'Main', sources: [{ id: 'i', kind: 'image', name: 'Logo', path: 'asset:a1' }, { id: 't', kind: 'text', name: 'Words', fromFile: true, path: 'asset:a2' }] }],
  transition: null,
  assets: {
    a1: { name: 'logo.png', data: picture.toString('base64') },
    a2: { name: 'words.txt', data: Buffer.from('hello\r\nthere').toString('base64') },
    a3: { name: '..\\..\\run.exe', data: Buffer.from('MZ').toString('base64') }
  }
}) as Pack

void (async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hydracast-account-'))

  // ---- licences --------------------------------------------------------------
  const good = licenceFor()
  check('a licence signed by the site is accepted', verifyLicence(good.licence, good.signature, publicKey)?.user === 'ada')
  check('one edited afterwards is not', verifyLicence(good.licence.replace('ada', 'bob'), good.signature, publicKey) === null)
  const forged = sign(JSON.parse(good.licence), forger.privateKey)
  check('nor one signed by anyone else', verifyLicence(forged.licence, forged.signature, publicKey) === null)
  check('nor rubbish', verifyLicence('{}', 'AAAA', publicKey) === null && verifyLicence('x', 'y', 'z') === null)

  // ---- the vault -------------------------------------------------------------
  let holder: Holder | null = { user: 'ada', device: 'pc-1' }
  let now = 2000
  const vault = new Vault(path.join(root, 'vault'), sealOf(7), publicKey, () => holder, () => now)

  check('a pack without a genuine licence is not stored', throws(() => vault.store(PACK, pack, forged.licence, forged.signature)).includes('valid licence'))
  check('nor under a licence for a different pack', throws(() => vault.store(PACK, pack, ...Object.values(licenceFor({ pack: 'other' })) as [string, string])).includes('valid licence'))
  const paths = vault.store(PACK, pack, good.licence, good.signature)
  check('a stored pack answers with where its files now are', isVaultPath(paths.a1) && parseVaultPath(paths.a1)?.asset === 'a1')
  check('a program inside a pack is never stored', paths.a3 === undefined)
  const onDisk = fs.readdirSync(path.join(root, 'vault', PACK))
  check('only its usable files are written', onDisk.sort().join() === 'a1.bin,a2.bin,licence.json', onDisk.join())
  const raw = fs.readFileSync(path.join(root, 'vault', PACK, 'a1.bin'))
  check('what is on disk is not the picture', !raw.includes(picture) && raw.length > picture.length)
  check('nor is the key kept as it is', !fs.readFileSync(path.join(root, 'vault', 'key.bin')).equals(sealOf(7).unseal(fs.readFileSync(path.join(root, 'vault', 'key.bin')))))
  check('the account it is licensed to can open it', vault.read(paths.a1).equals(picture))
  check('a vault path cannot climb out of the vault', parseVaultPath(`vault://${PACK}/../a1/x.png`) === null && throws(() => vault.read('vault://../../a1/x.png')).length > 0)

  holder = null
  check('signed out, it does not open', throws(() => vault.read(paths.a1)).includes('Sign in'))
  holder = { user: 'bob', device: 'pc-1' }
  check('nor for another account on the same PC', throws(() => vault.read(paths.a1)).includes('different account'))
  holder = { user: 'ada', device: 'pc-2' }
  check('nor on a PC it was not licensed to', throws(() => vault.read(paths.a1)).includes('different PC'))
  holder = { user: 'ada', device: 'pc-1' }
  now = 1000 + 7 * DAY + 1
  check('nor once the licence has run out', throws(() => vault.read(paths.a1)).includes('offline too long'))
  check('a forged renewal is refused', !vault.setLicence(PACK, forged.licence, forged.signature) && throws(() => vault.read(paths.a1)).length > 0)
  const renewed = licenceFor({ issued: now, expires: now + 7 * DAY })
  check('a genuine renewal opens it again', vault.setLicence(PACK, renewed.licence, renewed.signature) && vault.read(paths.a1).equals(picture))

  // The folder copied to another machine: same files, but Windows there cannot unseal the key.
  fs.cpSync(path.join(root, 'vault'), path.join(root, 'copied'), { recursive: true })
  const elsewhere = new Vault(path.join(root, 'copied'), sealOf(9), publicKey, () => holder, () => now)
  check('copied to another PC, the vault does not open', throws(() => elsewhere.read(paths.a1)).length > 0)

  fs.copyFileSync(path.join(root, 'vault', PACK, 'a2.bin'), path.join(root, 'vault', PACK, 'a1.bin'))
  check('one file swapped for another is detected', throws(() => vault.read(paths.a1)).length > 0)
  vault.store(PACK, pack, renewed.licence, renewed.signature)
  vault.revoke(PACK)
  check('a pack the account no longer owns stops opening', throws(() => vault.read(paths.a1)).includes('not in your library'))
  check('and is still listed for the next renewal', vault.packs().join() === PACK)
  vault.setLicence(PACK, renewed.licence, renewed.signature)

  // ---- sources reading from the vault ----------------------------------------
  setVaultReader((file) => vault.read(file))
  check('an image source reads its picture from the vault', (await readImage(paths.a1)) === `data:image/png;base64,${picture.toString('base64')}`)
  check('a text source reads its file from the vault', (await readText(paths.a2)) === 'hello\nthere')
  const video = vaultPath(PACK, 'a1', 'sting.webm')
  const whole = await serveMedia(new Request(`hydra-media://file/${encodeURIComponent(video)}`))
  check('media is served from the vault', whole.status === 200 && Buffer.from(await whole.arrayBuffer()).equals(picture))
  const part = await serveMedia(new Request(`hydra-media://file/${encodeURIComponent(video)}`, { headers: { range: 'bytes=2-4' } }))
  check('in ranges, as a video element asks', part.status === 206 && Buffer.from(await part.arrayBuffer()).equals(picture.subarray(2, 5)) && part.headers.get('content-range') === `bytes 2-4/${picture.length}`)
  holder = null
  closeVault()
  check('signed out, a source gets nothing', (await readImage(paths.a1)) === null && (await serveMedia(new Request(`hydra-media://file/${encodeURIComponent(video)}`))).status === 404)
  holder = { user: 'ada', device: 'pc-1' }

  // ---- installing and exporting ----------------------------------------------
  let n = 0
  const installed = installPack(structuredClone(DEFAULT_STUDIO), pack, paths, () => `id-${++n}`, false)
  const logo = installed.scenes[1].sources.find((s) => s.name === 'Logo') as SceneSource
  check('an installed library pack points its sources at the vault', logo.path === paths.a1)
  const stung = { ...pack, transition: { kind: 'stinger' as const, durationMs: 400, path: 'asset:a1', cutMs: 650, volume: 0.8, monitor: 'both' as const } }
  const oldSting = { ...structuredClone(DEFAULT_STUDIO), transition: { kind: 'stinger' as const, durationMs: 300, path: 'C:\\old\\sting.webm', cutMs: 1000, volume: 1, monitor: 'off' as const } }
  const swappedStudio = installPack(ensureStudio(oldSting, true), stung, paths, () => `id-${++n}`, true)
  const swapped = swappedStudio.transition

  // ---- stingers are remembered -------------------------------------------------
  const names = swappedStudio.stingers.map((x) => x.name).join('|')
  check('the stinger that was replaced is still on the saved list, beside the new one under its pack\'s name', names === `sting|${pack.name}`, names)
  const backAgain = pickStinger(swappedStudio, 'C:\\old\\sting.webm').transition
  check('and can be chosen again with the settings it had', backAgain.kind === 'stinger' && backAgain.path === 'C:\\old\\sting.webm' && backAgain.cutMs === 1000 && backAgain.monitor === 'off')
  const passedOver = installPack(ensureStudio(oldSting, true), stung, paths, () => `id-${++n}`, false)
  check('a pack\'s stinger is saved even when it was not switched to', passedOver.transition.path === 'C:\\old\\sting.webm' && passedOver.stingers.some((x) => x.path === paths.a1))
  const tuned = keepStinger({ ...swappedStudio, transition: { ...swapped, cutMs: 900 } })
  check('changing a stinger\'s settings changes what is saved, without a second entry', tuned.stingers.length === 2 && tuned.stingers.find((x) => x.path === paths.a1)?.cutMs === 900)
  const faded = ensureStudio({ ...swappedStudio, transition: { ...swapped, kind: 'fade' } }, true)
  check('switching to a plain transition forgets nothing', faded.stingers.length === 2)
  const forgotten = forgetStinger(swappedStudio, paths.a1)
  check('forgetting the stinger in use leaves a cut and takes it off the list', forgotten.transition.kind === 'cut' && forgotten.stingers.length === 1 && ensureStudio(forgotten, true).stingers.length === 1)
  check('a studio saved before stingers were remembered keeps the one it still names', ensureStudio({ transition: { kind: 'slide-left', path: 'D:\\x\\neon.webm' } } as never, true).stingers[0]?.name === 'neon')
  check('a library pack with a stinger replaces the one in use', swapped.path === paths.a1 && swapped.cutMs === 650 && swapped.monitor === 'both')
  let mixed = addSource(installed, installed.scenes[1].id, { ...logo, id: 'own', name: 'Mine', path: 'C:\\art\\mine.png' })
  mixed = { ...mixed, transition: { kind: 'stinger', durationMs: 400, path: vaultPath(PACK, 'a9', 's.webm'), cutMs: 500 } }
  const exported = buildPack(mixed, [installed.scenes[1].id], { name: 'Resold', author: 'x', description: '' }, true)
  check('exporting leaves purchased files behind', Object.values(exported.files).join() === 'C:\\art\\mine.png' && !JSON.stringify(exported).includes('vault://'))
  check('the source that used one is exported empty', exported.pack.scenes[0].sources.find((s) => s.name === 'Logo')?.path === '')

  // ---- the account: sign-in ---------------------------------------------------
  const seal = { seal: (t: string) => Buffer.from(`sealed:${t}`), unseal: (b: Buffer) => b.toString().replace(/^sealed:/, '') }
  const site = { confirmed: false, saves: [] as string[], kinds: [] as string[], fail: 0, auth: [] as string[], token: 'tok-1', dead: false }
  const fetcher = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const target = new URL(url).pathname
    const auth = (init.headers as Record<string, string> | undefined)?.authorization ?? ''
    const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status })
    if (target === '/api/app/link/start') return json({ code: 'ABCD2345', verifyUrl: 'https://site/link?code=ABCD2345', pollToken: 'p', expiresIn: 600 })
    if (target === '/api/app/link/poll') return site.confirmed ? json({ token: site.token, user: { id: 'ada', name: 'Ada', avatar: '' } }) : json({ pending: true }, 202)
    site.auth.push(auth)
    if (site.dead || auth !== `Bearer ${site.token}`) return json({ error: 'no' }, 401)
    if (target === '/api/app/studio' && init.method === 'PUT') {
      if (site.fail > 0) {
        site.fail--
        return json({ error: 'busy' }, 503)
      }
      site.saves.push(String(init.body))
      site.kinds.push((init.headers as Record<string, string>)['x-hydracast-backup'])
      return json({ saved: 1 })
    }
    if (target === '/api/app/studio/versions') return json({ versions: [{ id: '1759485779045', saved: 1, kind: 'manual', scenes: 2 }] })
    if (target === '/api/app/studio/versions/1759485779045') return json({ scenes: ['old'] })
    if (target === '/api/app/studio') return new Response('{"scenes":[]}', { headers: { 'x-hydracast-device': 'pc-9' } })
    return json({}, 404)
  }
  const dir = path.join(root, 'account')
  const timing = { poll: 20, saveAfter: 30, retry: [40, 80] }
  const account = new Account(dir, seal, 'https://site', fetcher, timing)
  const states: string[] = []
  account.on('change', (s) => states.push(s.sync))
  let signedIn = 0
  account.on('signed-in', () => signedIn++)

  check('a new install is signed out, with an id of its own', !account.signedIn && /^[\w-]{8,64}$/.test(account.deviceId))
  account.queueStudio({ scenes: [1] })
  await sleep(80)
  check('nothing is sent while signed out', site.saves.length === 0)
  const link = await account.startSignIn('My PC')
  check('signing in shows a code to confirm', link.code === 'ABCD2345' && account.state().linking?.code === 'ABCD2345')
  await sleep(70)
  check('and waits until it is confirmed', !account.signedIn)
  site.confirmed = true
  await sleep(70)
  check('once confirmed the app is signed in', account.signedIn && signedIn === 1 && account.state().user?.name === 'Ada' && account.state().linking === null)
  const stored = fs.readFileSync(path.join(dir, 'account.bin')).toString()
  check('its token is kept sealed', stored.startsWith('sealed:'))
  const reopened = new Account(dir, seal, 'https://site', fetcher, timing)
  check('a restart is still signed in, on the same device', reopened.signedIn && reopened.deviceId === account.deviceId)

  // ---- the account: backing scenes up ----------------------------------------
  check('a PC does not send its changes until told to', !account.state().autoBackup)
  account.queueStudio({ scenes: ['x'] })
  await sleep(80)
  check('so changes stay on this PC', site.saves.length === 0)
  account.backUpNow({ scenes: ['by hand'] })
  await sleep(40)
  check('a backup asked for goes at once, marked as asked for', site.saves[0] === '{"scenes":["by hand"]}' && site.kinds[0] === 'manual')
  account.setAutoBackup(true, { scenes: ['on'] })
  await sleep(80)
  check('turning automatic backup on sends the scenes as they are', site.saves[1] === '{"scenes":["on"]}' && site.kinds[1] === 'auto')
  check('and is remembered across a restart', new Account(dir, seal, 'https://site', fetcher, timing).state().autoBackup)
  site.saves.length = 0
  site.kinds.length = 0

  account.queueStudio({ scenes: ['a'] })
  account.queueStudio({ scenes: ['b'] })
  account.queueStudio({ scenes: ['c'] })
  await sleep(120)
  check('a burst of changes is sent once, as the latest', site.saves.length === 1 && site.saves[0] === '{"scenes":["c"]}', site.saves.join(' | '))
  check('and reported as saved', account.state().sync === 'saved' && account.state().syncedAt !== null)

  site.fail = 3
  account.queueStudio({ scenes: ['d'] })
  await sleep(90)
  check('a save that fails is retried, and says so', account.state().sync === 'retrying' && account.state().error.includes('trying again'))
  account.queueStudio({ scenes: ['e'] })
  await sleep(500)
  check('it keeps trying until it gets through, with the newest scenes', site.saves[site.saves.length - 1] === '{"scenes":["e"]}' && !site.saves.includes('{"scenes":["d"]}'), site.saves.join(' | '))
  check('then says saved again', account.state().sync === 'saved' && account.state().error === '')
  check('scenes from the account can be fetched back', (await account.pullStudio())?.device === 'pc-9')
  const kept = await account.studioVersions()
  check('earlier versions can be listed', kept.length === 1 && kept[0].kind === 'manual')
  check('and one fetched whole', JSON.stringify(await account.studioVersion(kept[0].id)) === '{"scenes":["old"]}')
  check('a made-up version id is not even asked for', await account.studioVersion('../x').then(() => false, () => true))

  account.setAutoBackup(false, null)
  const before = site.saves.length
  account.queueStudio({ scenes: ['after off'] })
  await sleep(80)
  check('turning it off stops changes going', site.saves.length === before)

  site.dead = true
  account.backUpNow({ scenes: ['f'] })
  await sleep(120)
  check('a token the site no longer accepts signs the app out', !account.signedIn && account.state().sync === 'off' && !fs.existsSync(path.join(dir, 'account.bin')))
  account.dispose()
  reopened.dispose()

  fs.rmSync(root, { recursive: true, force: true })
  console.log(failures ? `\n${failures} FAILED` : '\nALL CHECKS PASSED')
  process.exit(failures ? 1 : 0)
})()
