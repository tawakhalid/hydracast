/**
 * Free-only mode and the screening of uploads, end to end in Miniflare with
 * the vision model stood in for.
 *
 * The promises under test: with selling off nothing can be priced or bought
 * whatever PayPal credentials are set; and an upload that carries another
 * creator's file, another store's name, sexual wording or a picture the model
 * calls nudity reaches the reviewer with that said on it - while what nothing
 * looked at is said too, rather than passed off as clean.
 */
import fs from 'fs'
import path from 'path'
import { fileURLToPath } from 'url'
import { Miniflare } from 'miniflare'

const here = path.dirname(fileURLToPath(import.meta.url))
const ORIGIN = 'https://packs.test'

let failures = 0
const check = (label, pass, extra = '') => {
  if (!pass) failures++
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}${extra ? '   (' + extra + ')' : ''}`)
}

/**
 * The vision model. It "sees" whatever word is written in the test picture's
 * bytes, and answers the way a model does - once wrapped in chatter.
 */
const fakeModel = `
export default function () {
  return {
    async run(model, input) {
      const url = input.messages[1].content[1].image_url.url
      const seen = atob(url.slice(url.indexOf(',') + 1))
      if (seen.includes('BROKEN')) throw new Error('model exploded')
      if (seen.includes('QUOTA')) throw new Error('you have used up your daily free allocation of 10,000 neurons')
      if (seen.includes('GIBBERISH')) return { response: 'I cannot help with that.' }
      const verdict = {
        nudity: seen.includes('BARE'),
        sexual: seen.includes('LINGERIE'),
        marks: seen.includes('STAMPED') ? 'shutterstock' : '',
        why: seen.includes('BARE') ? 'exposed chest' : 'a plain logo'
      }
      return { response: seen.includes('CHATTY') ? 'Sure! Here you go:\\n' + JSON.stringify(verdict) + '\\nHope that helps.' : JSON.stringify(verdict) }
    }
  }
}`

const options = (admin = '', extra = {}) => ({
  workers: [
    {
      name: 'site',
      modules: true,
      scriptPath: path.join(here, '.worker.mjs'),
      compatibilityDate: '2025-09-01',
      d1Databases: ['DB'],
      r2Buckets: ['PACKS'],
      // PayPal credentials are present throughout: selling stays shut regardless.
      bindings: { ADMIN_USER_IDS: admin, MAX_PACK_MB: '1', PAYPAL_CLIENT_ID: 'pp-id', PAYPAL_CLIENT_SECRET: 'pp-secret', ...extra },
      wrappedBindings: { AI: 'fake-model' }
    },
    { name: 'fake-model', modules: true, script: fakeModel }
  ]
})
const mf = new Miniflare(options())
let db = await mf.getD1Database('DB')
const schema = fs
  .readdirSync(path.join(here, '..', 'migrations'))
  .sort()
  .map((f) => fs.readFileSync(path.join(here, '..', 'migrations', f), 'utf-8'))
  .join(';')
for (const statement of schema.replace(/--.*$/gm, '').split(';').map((s) => s.trim()).filter(Boolean)) {
  await db.prepare(statement).run()
}

function browser() {
  const jar = new Map()
  const send = async (target, init = {}) => {
    const headers = new Headers(init.headers ?? {})
    if (jar.size) headers.set('cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '))
    if (init.method === 'POST') headers.set('origin', ORIGIN)
    const res = await mf.dispatchFetch(ORIGIN + target, { method: init.method ?? 'GET', headers, body: init.body, redirect: 'manual' })
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(';')
      const at = pair.indexOf('=')
      if (pair.slice(at + 1)) jar.set(pair.slice(0, at), pair.slice(at + 1))
      else jar.delete(pair.slice(0, at))
    }
    return res
  }
  return {
    get: (target) => send(target),
    post: (target, fields) => send(target, { method: 'POST', body: fields instanceof FormData ? fields : new URLSearchParams(fields) }),
    async signUp(name) {
      await this.post('/signup', { name, email: `${name.toLowerCase()}@example.com`, password: 'a long enough password', agree: 'yes', age: 'yes' })
      return /user id is <code>([0-9a-f-]{36})/.exec(await (await send('/account')).text())[1]
    },
    /** Publishes, and says which pack it became. */
    async publish(form) {
      const res = await this.post('/upload', form)
      return /\/packs\/([0-9a-f-]{36})/.exec(res.headers.get('location') ?? '')?.[1] ?? ''
    }
  }
}

/** A 112x112 PNG as far as its header goes, big enough to be fingerprinted, with a word written in it. */
const picture = (word, size = 3000) => {
  const bytes = new Uint8Array(size)
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 112, 0, 0, 0, 112])
  bytes.set(new TextEncoder().encode(word), 40)
  return bytes
}
const tiny = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])

/** An upload: `assets` go inside the pack, `graphics` beside it as channel pictures. */
const upload = ({ name = 'Glow', description = 'A tidy overlay', assets = {}, graphics = [], text = 'Be right back', price } = {}) => {
  const files = Object.entries(assets)
  const form = new FormData()
  form.set(
    'pack',
    new File(
      [
        JSON.stringify({
          format: 'hydracast-pack',
          version: 1,
          name,
          author: 'Someone',
          description,
          canvas: { width: 1920, height: 1080 },
          scenes: [{ id: 's', name: 'Main', sources: [{ id: 't', kind: 'text', name: 'Label', text, visible: true, locked: false, opacity: 1, x: 0, y: 0, width: 10, height: 10 }] }],
          transition: null,
          assets: Object.fromEntries(files.map(([file, bytes], n) => [`a${n + 1}`, { name: file, data: Buffer.from(bytes).toString('base64') }]))
        })
      ],
      'glow.hydrapack'
    )
  )
  for (const [file, bytes] of graphics) form.append('graphics', new File([bytes], file, { type: 'image/png' }))
  form.set('preview', new File([tiny], 'shot.png', { type: 'image/png' }))
  form.set('category', 'overlay')
  if (price !== undefined) form.set('price', price)
  form.set('rules', 'yes')
  form.set('creator', 'yes')
  form.set('creatorAge', 'adult')
  return form
}

const one = (sql, ...args) => db.prepare(sql).bind(...args).first()
const all = async (sql, ...args) => (await db.prepare(sql).bind(...args).all()).results
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** Turns the timer until no more than `leave` files are waiting. */
async function screen(leave = 0) {
  const worker = await mf.getWorker('site')
  for (let turn = 0; turn < 40; turn++) {
    await worker.scheduled({ cron: '*/5 * * * *' })
    await pause(120)
    if ((await one("SELECT COUNT(*) AS n FROM screenings WHERE state = 'waiting'")).n <= leave) return
  }
}
/** What the reviewer is shown about one pack. */
const reviewed = async (admin, id) => {
  const page = await (await admin.get('/admin')).text()
  const at = page.indexOf(`/packs/${id}"><b>`)
  const end = page.indexOf('<div class="row">', at)
  return at < 0 ? '' : page.slice(at, end < 0 ? undefined : end)
}

try {
  const ada = browser()
  await ada.signUp('Ada')
  const bob = browser()
  await bob.signUp('Bob')
  const admin = browser()
  const adminId = await admin.signUp('Rev')
  await mf.setOptions(options(adminId))
  db = await mf.getD1Database('DB')

  // ---- free-only -------------------------------------------------------------
  await ada.post('/account/paypal', { paypal: 'ada@paypal.example', adult: 'yes' })
  check('with selling off, the account page says everything is free', (await (await bob.get('/account')).text()).includes('Everything here is free'))
  check('no price can be set on an upload', !(await (await ada.get('/upload')).text()).includes('name="price"'))
  check('and one sent anyway is refused', (await ada.publish(upload({ price: '9.99' }))) === '')
  const home = await (await ada.get('/')).text()
  check('the front page promises free packs, not a commission', home.includes('Free, all of it') && !home.includes('fair when not'))
  check('the library offers no "Paid" filter', !(await (await ada.get('/packs')).text()).includes('price=paid'))

  const logo = picture('ADA-LOGO')
  const first = await ada.publish(upload({ assets: { 'logo.png': logo, 'ding.mp3': picture('SOUND').fill(7, 0, 30) } }))
  check('a free pack is still accepted', !!first)
  await admin.post(`/admin/packs/${first}`, { decision: 'approved' })
  await db.prepare('UPDATE packs SET price_cents = 500 WHERE id = ?').bind(first).run()
  const priced = await (await bob.get(`/packs/${first}`)).text()
  check('a pack that somehow has a price cannot be bought', priced.includes('sales are not open yet') && !priced.includes(`/packs/${first}/buy`))
  const bought = await bob.post(`/packs/${first}/buy`, {})
  check('even by asking directly', !(bought.headers.get('location') ?? '').includes('paypal') && !(await one('SELECT 1 AS x FROM purchases LIMIT 1')))
  await db.prepare('UPDATE packs SET price_cents = 0 WHERE id = ?').bind(first).run()

  // ---- a clean upload --------------------------------------------------------
  await screen()
  const rows = await all('SELECT ref, state, sha256 FROM screenings WHERE pack_id = ? ORDER BY ref', first)
  check('every file of an upload is screened, and its wording', rows.map((r) => r.ref).join() === 'asset:a1,asset:a2,preview,text', rows.map((r) => r.ref).join())
  check('each file is fingerprinted', rows.filter((r) => r.ref !== 'text').every((r) => /^[0-9a-f]{64}$/.test(r.sha256)))
  check('a clean upload comes out clear', rows.every((r) => r.state === 'clear'), rows.map((r) => r.state).join())

  // ---- re-uploads ------------------------------------------------------------
  const again = await ada.publish(upload({ name: 'Glow 2', assets: { 'logo.png': logo } }))
  const stolen = await bob.publish(upload({ name: 'Bobs own', assets: { 'renamed.png': logo, 'mine.png': picture('BOB-ART') } }))
  const asPicture = await bob.publish(upload({ name: 'Bobs emotes', graphics: [['emote.png', logo]] }))
  await screen()
  check('a creator may reuse their own file', (await all("SELECT 1 FROM screenings WHERE pack_id = ? AND state = 'flagged'", again)).length === 0)
  const copy = await one("SELECT findings FROM screenings WHERE pack_id = ? AND ref = 'asset:a1'", stolen)
  check("another creator's file is flagged as a copy, even renamed", copy.findings.includes('"copy"') && copy.findings.includes('by Ada'), copy.findings)
  check('the rest of that pack is not', (await one("SELECT state FROM screenings WHERE pack_id = ? AND ref = 'asset:a2'", stolen)).state === 'clear')
  check('and so is the same file sent as a channel picture', (await one("SELECT state FROM screenings WHERE pack_id = ? AND ref = 'graphic:0'", asPicture)).state === 'flagged')
  check('the original is not blamed for its copies', (await all("SELECT 1 FROM screenings WHERE pack_id = ? AND state = 'flagged'", first)).length === 0)
  const shown = await reviewed(admin, stolen)
  check('the reviewer is told, with the original to compare', shown.includes('Copied file') && shown.includes(`/packs/${first}`) && shown.includes('Approve anyway'), shown.slice(0, 200))
  check('a clean pack says so', (await reviewed(admin, again)).includes('Screening found nothing'))

  // ---- wording ---------------------------------------------------------------
  const worded = await bob.publish(upload({ name: 'Sexy neon', description: 'Bought from OWN3D, sharing it', text: 'nsfw stream', assets: { 'Streamlabs_frame.png': picture('FRAME') } }))
  const words = (await one("SELECT state, findings FROM screenings WHERE pack_id = ? AND ref = 'text'", worded)).findings
  check('sexual wording is flagged the moment it arrives', words.includes('The name uses the word') && words.includes('nsfw'), words)
  check("so is another store's name, in a description or a file name", words.includes('names OWN3D') && words.includes('names Streamlabs'))
  check('a store name run into other letters is not one', !words.includes('names Etsy') && !(await one("SELECT findings FROM screenings WHERE pack_id = ? AND ref = 'text'", (await ada.publish(upload({ name: 'Poetsy', description: 'a streamlabsolute joke' }))))).findings.includes('names'))
  check('ordinary words that only contain one are not', !(await one("SELECT findings FROM screenings WHERE pack_id = ? AND ref = 'text'", (await ada.publish(upload({ name: 'Essex sextant', description: 'for canvas and budgets' }))))).findings.includes('uses the word'))

  // ---- pictures --------------------------------------------------------------
  const seen = await bob.publish(
    upload({
      name: 'Pictures',
      assets: { 'bare.png': picture('BARE'), 'pose.png': picture('LINGERIE CHATTY'), 'stock.png': picture('STAMPED'), 'meta.png': picture('made by Nerd or Die'), 'fine.png': picture('FINE') }
    })
  )
  await screen()
  const by = Object.fromEntries((await all('SELECT label, state, findings, note FROM screenings WHERE pack_id = ?', seen)).map((r) => [r.label, r]))
  check('a picture the model calls nudity is flagged', by['bare.png'].findings.includes('looks like nudity: exposed chest'), by['bare.png'].findings)
  check('a suggestive one too, when the model wraps its answer in chatter', by['pose.png'].findings.includes('looks sexual'), by['pose.png'].findings)
  check('a stock watermark the model reads is flagged', by['stock.png'].findings.includes('names Shutterstock'), by['stock.png'].findings)
  check("a store's name inside a file's own data is flagged", by['meta.png'].findings.includes('names Nerd or Die'), by['meta.png'].findings)
  check('an ordinary picture is clear', by['fine.png'].state === 'clear')
  check('the reviewer sees each kind', (await reviewed(admin, seen)).includes('Sexual content') && (await reviewed(admin, seen)).includes('Another store'))

  // ---- what nothing looked at ------------------------------------------------
  const blind = await bob.publish(upload({ name: 'Blind', assets: { 'sting.webm': picture('VIDEO').fill(1, 0, 30), 'broken.png': picture('BROKEN'), 'odd.png': picture('GIBBERISH') } }))
  await screen()
  const blindRows = Object.fromEntries((await all('SELECT label, state, note, tries FROM screenings WHERE pack_id = ?', blind)).map((r) => [r.label, r]))
  check('video is marked as not watched, not as clean', blindRows['sting.webm'].state === 'unchecked' && blindRows['sting.webm'].note.includes('video'))
  check('a picture the model fails on is retried, then handed to the reviewer', blindRows['broken.png'].state === 'unchecked' && blindRows['broken.png'].note.includes('model exploded') && blindRows['broken.png'].tries === 2, JSON.stringify(blindRows['broken.png']))
  check('as is one it answers nonsense about', blindRows['odd.png'].state === 'unchecked' && blindRows['odd.png'].note.includes('answer that could be read'))
  check('the reviewer is told to look at them', (await reviewed(admin, blind)).includes('3 not looked at automatically'))

  // ---- running out of the free allowance -------------------------------------
  const late = await bob.publish(upload({ name: 'Late', assets: { 'wait.png': picture('QUOTA') } }))
  await screen(1)
  await screen(1)
  const waiting = await one("SELECT state, tries FROM screenings WHERE pack_id = ? AND ref = 'asset:a1'", late)
  check('when the free allowance runs out, pictures wait instead of passing', waiting.state === 'waiting' && waiting.tries === 0, JSON.stringify(waiting))
  check('and the reviewer sees that they are waiting', (await reviewed(admin, late)).includes('Still screening 1 file'))

  // ---- housekeeping ----------------------------------------------------------
  await bob.post(`/packs/${late}/delete`, {})
  check('deleting a pack removes what was recorded about it', (await all('SELECT 1 FROM screenings WHERE pack_id = ?', late)).length === 0)
  await db.prepare('DELETE FROM screenings WHERE pack_id = ?').bind(first).run()
  check('a pack from before screening shows as not screened', (await db.prepare("UPDATE packs SET status = 'pending' WHERE id = ?").bind(first).run()) && (await reviewed(admin, first)).includes('Not screened yet'))
  await screen()
  const redone = await all('SELECT ref, state FROM screenings WHERE pack_id = ?', first)
  check('and the timer goes back over it', redone.length === 4 && redone.every((r) => r.state === 'clear'), JSON.stringify(redone))
  check('without flagging the original for the copies made of it', (await all("SELECT 1 FROM screenings WHERE pack_id = ? AND state = 'flagged'", first)).length === 0)

  // ---- without the model -----------------------------------------------------
  const plain = options(adminId)
  delete plain.workers[0].wrappedBindings
  await mf.setOptions(plain)
  db = await mf.getD1Database('DB')
  const unseen = await bob.publish(upload({ name: 'Unseen', assets: { 'bare.png': picture('BARE 2'), 'copy.png': logo } }))
  await screen()
  const unseenRows = Object.fromEntries((await all('SELECT label, state, note FROM screenings WHERE pack_id = ?', unseen)).map((r) => [r.label, r]))
  check('with the picture check off, pictures are marked as not looked at', unseenRows['bare.png'].state === 'unchecked' && unseenRows['bare.png'].note.includes('switched off'))
  check('and copies are still caught', unseenRows['copy.png'].state === 'flagged')
} catch (err) {
  failures++
  console.log('FAIL  the run threw', err)
}

await mf.dispose()
console.log(failures ? `\n${failures} FAILED` : '\nALL CHECKS PASSED')
process.exit(failures ? 1 : 0)
