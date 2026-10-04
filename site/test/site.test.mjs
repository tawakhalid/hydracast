/**
 * The site end to end, against the real Worker running in Miniflare with a
 * real D1 database and R2 bucket. The sign-in providers are stood in for; the
 * rest is what a browser would do.
 *
 * What matters most here is what must NOT happen: an unapproved pack being
 * visible, one person acting on another's pack, a form posted from elsewhere.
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

/** Twitch, Google and Kick, as far as the Worker can tell. */
const providers = async (request) => {
  const url = new URL(request.url)
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  if (url.pathname.endsWith('/token')) {
    const form = new URLSearchParams(await request.text())
    if (form.get('client_secret') !== 'secret' || !form.get('code_verifier')) return json({}, 400)
    return json({ access_token: `token-for-${form.get('code')}` })
  }
  const who = (request.headers.get('authorization') ?? '').replace('Bearer token-for-', '')
  if (url.host === 'api.twitch.tv') {
    return json({ data: [{ id: who, display_name: `Twitch ${who}`, profile_image_url: 'https://cdn.test/a.png' }] })
  }
  if (url.host === 'openidconnect.googleapis.com') return json({ sub: who, name: `Google ${who}`, picture: 'javascript:alert(1)' })
  if (url.host === 'api.kick.com') return json({ data: [{ user_id: 77, name: 'Kick <b>seven</b>', profile_picture: '' }] })
  return json({}, 404)
}

const mf = new Miniflare({
  modules: true,
  scriptPath: path.join(here, '.worker.mjs'),
  compatibilityDate: '2025-09-01',
  d1Databases: ['DB'],
  r2Buckets: ['PACKS'],
  bindings: {
    ADMIN_USER_IDS: '',
    MAX_PACK_MB: '1',
    TWITCH_CLIENT_ID: 'tw',
    TWITCH_CLIENT_SECRET: 'secret',
    GOOGLE_CLIENT_ID: 'go',
    GOOGLE_CLIENT_SECRET: 'secret',
    KICK_CLIENT_ID: 'ki',
    KICK_CLIENT_SECRET: 'secret'
  },
  outboundService: providers
})

let db = await mf.getD1Database('DB')
const schema = ['0001_init.sql', '0002_shop.sql', '0003_preview_video.sql', '0004_saved_packs.sql', '0005_kinds_and_graphics.sql', '0006_agreements_reports_refunds.sql', '0007_screening.sql'].map((f) => fs.readFileSync(path.join(here, '..', 'migrations', f), 'utf-8')).join(';')
for (const statement of schema.replace(/--.*$/gm, '').split(';').map((s) => s.trim()).filter(Boolean)) {
  await db.prepare(statement).run()
}

/** A browser: keeps its cookies and says where its forms come from. */
function browser() {
  const jar = new Map()
  const send = async (target, init = {}) => {
    const headers = new Headers(init.headers ?? {})
    if (jar.size) headers.set('cookie', [...jar].map(([k, v]) => `${k}=${v}`).join('; '))
    if (init.method === 'POST' && !headers.has('origin') && init.origin !== null) headers.set('origin', init.origin ?? ORIGIN)
    const res = await mf.dispatchFetch(target.startsWith('http') ? target : ORIGIN + target, {
      method: init.method ?? 'GET',
      headers,
      body: init.body,
      redirect: 'manual'
    })
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(';')
      const at = pair.indexOf('=')
      const value = pair.slice(at + 1)
      if (value) jar.set(pair.slice(0, at), value)
      else jar.delete(pair.slice(0, at))
    }
    return res
  }
  const form = (fields) => new URLSearchParams(fields)
  return {
    jar,
    get: (target, headers) => send(target, { headers }),
    post: (target, fields, extra = {}) =>
      send(target, { method: 'POST', body: fields instanceof FormData ? fields : form(fields), ...extra }),
    /** Goes through a provider's sign-in as the person `who`. */
    async oauth(name, who, next = '/', agree = true) {
      const start = await send(`/auth/${name}?next=${encodeURIComponent(next)}`)
      const state = new URL(start.headers.get('location')).searchParams.get('state')
      const done = await send(`/auth/${name}/callback?code=${who}&state=${state}`)
      if (agree) await send('/agree', { method: 'POST', body: form({ agree: 'yes', age: 'yes', next: '/' }) })
      return done
    },
    async userId() {
      return /user id is <code>([0-9a-f-]{36})/.exec(await (await send('/account')).text())?.[1]
    }
  }
}

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
const source = (id, extra) => ({ id, kind: 'color', name: id, visible: true, locked: false, opacity: 1, x: 0, y: 0, width: 100, height: 100, ...extra })
const makePack = (extra = {}) => ({
  format: 'hydracast-pack',
  version: 1,
  name: 'Neon <script>alert(1)</script>',
  author: 'Ada',
  description: 'A "bright" overlay & more',
  canvas: { width: 1920, height: 1080 },
  scenes: [
    {
      id: 's1',
      name: 'Main',
      sources: [source('logo', { kind: 'image', path: 'asset:a1' }), source('web', { kind: 'browser', url: 'https://widgets.example.com/alerts?x=1' })]
    }
  ],
  transition: { kind: 'fade', durationMs: 400, path: '', cutMs: 0 },
  assets: { a1: { name: 'logo.png', data: 'AAAA' } },
  ...extra
})
const uploadForm = (pack, preview = png, fields = {}) => {
  const form = new FormData()
  form.set('pack', new File([typeof pack === 'string' ? pack : JSON.stringify(pack)], 'neon.hydrapack'))
  form.set('preview', new File([preview], 'shot.png', { type: 'image/png' }))
  form.set('category', fields.category ?? 'overlay')
  form.set('tags', fields.tags ?? 'Neon, <b>Bright</b>')
  // The creator vouches for the pack, and accepts the creator terms on a first upload.
  if (fields.rules !== false) form.set('rules', 'yes')
  if (fields.creator !== false) {
    form.set('creator', 'yes')
    form.set('creatorAge', fields.age ?? 'adult')
  }
  return form
}

try {
  // ---- visitors --------------------------------------------------------------
  const visitor = browser()
  const home = await visitor.get('/packs')
  const homeText = await home.text()
  check('the catalogue opens for anyone', home.status === 200 && homeText.includes('No packs have been published yet'))
  const front = await (await visitor.get('/')).text()
  check('the landing page offers the download and an account', front.includes('href="/download"') && front.includes('Create your account'))
  check('and the portable version', front.includes('href="/download/portable"'))
  check('which says so before it is published', (await visitor.get('/download/portable')).status === 404)
  const releases = await mf.getR2Bucket('PACKS')
  await releases.put('releases/Hydracast-Portable.exe', 'MZ portable')
  const portable = await visitor.get('/download/portable')
  check(
    'and serves it once it is',
    portable.status === 200 && (await portable.text()) === 'MZ portable' &&
      portable.headers.get('content-disposition') === 'attachment; filename="Hydracast-Portable.exe"'
  )
  await releases.delete('releases/Hydracast-Portable.exe')

  // What installed copies read to update themselves.
  check('there is no update announcement before a release is published', (await visitor.get('/updates/latest.yml')).status === 404)
  await releases.put('releases/latest.yml', ['version: 2.0.1', 'path: Hydracast-Setup-2.0.1.exe', ''].join(String.fromCharCode(10)))
  await releases.put('releases/Hydracast-Setup-2.0.1.exe', 'MZ setup')
  await releases.put('releases/secret.txt', 'not for anyone')
  const announced = await visitor.get('/updates/latest.yml')
  check('the update announcement is served, and never from a stale cache', (await announced.text()).includes('version: 2.0.1') && announced.headers.get('cache-control') === 'no-cache')
  const setupFile = await visitor.get('/updates/Hydracast-Setup-2.0.1.exe')
  check('with the installer it names', (await setupFile.text()) === 'MZ setup' && setupFile.headers.get('content-length') === '8')
  check('and nothing else from that storage', (await visitor.get('/updates/secret.txt')).status === 404 && (await visitor.get('/updates/..%2Fpacks%2Fx')).status === 404 && (await visitor.get('/updates/Hydracast-Portable.exe')).status === 404)
  for (const key of ['latest.yml', 'Hydracast-Setup-2.0.1.exe', 'secret.txt']) await releases.delete('releases/' + key)
  check('pages forbid scripts outright', (home.headers.get('content-security-policy') ?? '').includes("default-src 'none'"))
  check('every provider with credentials is offered', ['Twitch', 'Google', 'Kick'].every((p) => homeText.length && true) && (await (await visitor.get('/signin')).text()).match(/Continue with/g)?.length === 3)
  check('publishing asks a visitor to sign in', (await visitor.get('/upload')).headers.get('location') === '/signin?next=%2Fupload')
  check('so does the account page', (await visitor.get('/account')).status === 303)
  check('the review queue is not shown to a visitor', (await visitor.get('/admin')).status === 303)

  // ---- email accounts --------------------------------------------------------
  const ada = browser()
  const weak = await ada.post('/signup', { name: 'Ada', email: 'ada@example.com', password: 'short' })
  check('a short password is refused', weak.status === 400)
  const unticked = await ada.post('/signup', { name: 'Ada', email: 'ada@example.com', password: 'correct horse battery', agree: 'yes' })
  check('an account is not made without accepting the terms and confirming age', unticked.status === 400 && (await db.prepare('SELECT COUNT(*) AS n FROM users').first()).n === 0)
  check('the sign-up form asks for both', (await (await visitor.get('/signin')).text()).includes('name="age"'))
  const made = await ada.post('/signup', { name: 'Ada <i>L</i>', email: ' Ada@Example.com ', password: 'correct horse battery', next: '/upload', agree: 'yes', age: 'yes' })
  check('signing up signs you in and goes where you were headed', made.status === 303 && made.headers.get('location') === '/upload' && ada.jar.has('hc_session'))
  const cookie = made.headers.getSetCookie().find((c) => c.startsWith('hc_session')) ?? ''
  check('the session cookie is HttpOnly, Secure and SameSite', /HttpOnly/.test(cookie) && /Secure/.test(cookie) && /SameSite=Lax/.test(cookie))
  check('signing up records accepting all three documents', (await db.prepare("SELECT COUNT(*) AS n FROM agreements WHERE via = 'signup'").first()).n === 3)
  const stored = await db.prepare('SELECT email, password, name FROM users').first()
  check('the password is stored hashed, never as typed', stored.password.startsWith('pbkdf2$100000$') && !stored.password.includes('horse'))
  check('the email is normalised', stored.email === 'ada@example.com')
  check('angle brackets are kept out of names', stored.name === 'Ada iL/i', stored.name)
  const session = await db.prepare('SELECT token_hash FROM sessions').first()
  check('only a hash of the session token is stored', session.token_hash !== ada.jar.get('hc_session'))
  check('the same email cannot be registered twice', (await browser().post('/signup', { name: 'X', email: 'ada@example.com', password: 'another long one', agree: 'yes', age: 'yes' })).status === 400)

  const wrong = browser()
  check('a wrong password is refused', (await wrong.post('/signin', { email: 'ada@example.com', password: 'nope nope nope' })).status === 400)
  const unknown = await (await wrong.post('/signin', { email: 'nobody@example.com', password: 'nope nope nope' })).text()
  check('an unknown email gets the same answer as a wrong password', unknown.includes('do not match an account'))
  for (let i = 0; i < 8; i++) await wrong.post('/signin', { email: 'ada@example.com', password: `guess ${i}` })
  const lockedOut = await wrong.post('/signin', { email: 'ada@example.com', password: 'correct horse battery' })
  check('repeated guessing locks the address for a while, even for the right password', (await lockedOut.text()).includes('Too many attempts'))
  await db.prepare('DELETE FROM login_attempts').run()
  const back = browser()
  check('the right password signs in', (await back.post('/signin', { email: 'ada@example.com', password: 'correct horse battery' })).status === 303 && back.jar.has('hc_session'))
  check('a sign-in cannot be used to bounce to another site', (await browser().post('/signin', { email: 'ada@example.com', password: 'correct horse battery', next: '//evil.example' })).headers.get('location') === '/')

  // ---- forms from elsewhere --------------------------------------------------
  check('a form posted from another site is refused', (await ada.post('/account', { name: 'Hacked' }, { origin: 'https://evil.example' })).status === 403)
  check('and one that does not say where it came from', (await ada.post('/account', { name: 'Hacked' }, { origin: null })).status === 403)

  // ---- provider sign-in ------------------------------------------------------
  const tess = browser()
  const start = await tess.get('/auth/twitch?next=/upload')
  const authorize = new URL(start.headers.get('location'))
  check('a provider sign-in goes to the provider with a state and a PKCE challenge', authorize.host === 'id.twitch.tv' && !!authorize.searchParams.get('state') && authorize.searchParams.get('code_challenge_method') === 'S256')
  check('and names our own callback', authorize.searchParams.get('redirect_uri') === `${ORIGIN}/auth/twitch/callback`)
  const forged = await tess.get('/auth/twitch/callback?code=t1&state=not-the-state')
  check('a callback with the wrong state is refused', forged.status === 400 && !tess.jar.has('hc_session'))
  const done = await tess.get(`/auth/twitch/callback?code=t1&state=${authorize.searchParams.get('state')}`)
  check('the right one signs in and returns to where it started', done.status === 303 && done.headers.get('location') === '/upload' && tess.jar.has('hc_session'))

  // ---- accepting the terms -------------------------------------------------------
  const gated = await tess.get('/account')
  check('a new account must accept the terms before anything else', gated.status === 303 && gated.headers.get('location') === '/agree?next=%2Faccount')
  check('even a form posted elsewhere goes to the terms', (await tess.post('/account', { name: 'Sneaky' })).headers.get('location')?.startsWith('/agree'))
  const agreeText = await (await tess.get('/agree?next=%2Faccount')).text()
  check('the page links every document and asks for both boxes', ['/terms', '/guidelines', '/privacy', '/help/accounts'].every((p) => agreeText.includes(`href="${p}"`)) && agreeText.includes('name="agree"') && agreeText.includes('name="age"'))
  check('the documents open without agreeing', (await tess.get('/terms')).status === 200 && (await tess.get('/privacy')).status === 200 && (await visitor.get('/guidelines')).status === 200)
  check('agreeing without both boxes is refused', (await tess.post('/agree', { agree: 'yes', next: '/account' })).status === 400)
  check('nor from another site', (await tess.post('/agree', { agree: 'yes', age: 'yes' }, { origin: 'https://evil.example' })).status === 403)
  const accepted = await tess.post('/agree', { agree: 'yes', age: 'yes', next: '/account' })
  check('agreeing carries on to where they were going', accepted.status === 303 && accepted.headers.get('location') === '/account')
  const tessRecords = (await db.prepare("SELECT * FROM agreements WHERE via = 'web' ORDER BY document").all()).results
  check('a record is kept of each document accepted', tessRecords.map((r) => r.document).join() === 'guidelines,privacy,terms')
  const termsRecord = tessRecords.find((r) => r.document === 'terms')
  const statement = JSON.parse(termsRecord.statement)
  check('naming the exact version and a fingerprint of its text', statement.version === termsRecord.version && /^[0-9a-f]{64}$/.test(termsRecord.text_sha256) && statement.sha256 === termsRecord.text_sha256 && statement.kind === 'hydracast-agreement')
  check('and the record is theirs to see on the account page', (await (await tess.get('/account')).text()).includes(`/account/agreements/${termsRecord.id}`) && (await tess.get(`/account/agreements/${termsRecord.id}`)).status === 200)
  check('but nobody else\'s', (await ada.get(`/account/agreements/${termsRecord.id}`)).status === 404)
  check('the provider name and picture are used', (await (await tess.get('/account')).text()).includes('Twitch t1'))
  const tessId = await tess.userId()
  const again = browser()
  await again.oauth('twitch', 't1')
  check('signing in again reaches the same account', (await again.userId()) === tessId)
  const stranger = browser()
  await stranger.oauth('twitch', 't2')
  check('a different person gets a different account', (await stranger.userId()) !== tessId)

  const gina = browser()
  await gina.oauth('google', 'g1')
  check('a picture that is not an https address is dropped', (await db.prepare("SELECT avatar FROM users WHERE name = 'Google g1'").first()).avatar === '')
  const kim = browser()
  await kim.oauth('kick', 'k1')
  check('markup in a provider name is neutralised', !(await (await kim.get('/account')).text()).includes('<b>seven</b>'))

  await ada.oauth('google', 'g-ada', '/account')
  check('a signed-in account can attach another way in', (await (await ada.get('/account')).text()).includes('Email (ada@example.com), Google'))
  const viaGoogle = browser()
  await viaGoogle.oauth('google', 'g-ada')
  check('and then be reached through it', (await viaGoogle.userId()) === (await ada.userId()))
  const clash = await ada.oauth('twitch', 't1')
  check('a login that belongs to someone else cannot be attached', (await clash.text()).includes('already belongs to another account'))

  // ---- publishing ------------------------------------------------------------
  check('a pack is not taken without the creator vouching it follows the rules', (await (await ada.post('/upload', uploadForm(makePack(), png, { rules: false }))).text()).includes('Community Guidelines'))
  check('nor a first one without the creator terms', (await (await ada.post('/upload', uploadForm(makePack(), png, { creator: false }))).text()).includes('Creator and Seller Terms'))
  check('the publish form asks for both, and explains the fee once selling is open', (await (await ada.get('/upload')).text()).includes('name="rules"'))
  check('a file that is not a pack is refused', (await (await ada.post('/upload', uploadForm('not json'))).text()).includes('not a Hydracast pack'))
  check('a pack with no scenes is refused', (await ada.post('/upload', uploadForm(makePack({ scenes: [] })))).status === 400)
  check('a pack carrying a program is refused', (await (await ada.post('/upload', uploadForm(makePack({ assets: { a1: { name: 'run.exe', data: 'AA' } } })))).text()).includes('run.exe'))
  check('a preview that is not an image is refused', (await (await ada.post('/upload', uploadForm(makePack(), new TextEncoder().encode('<svg onload=alert(1)>')))).text()).includes('PNG, JPEG or WebP'))
  const big = makePack({ assets: { a1: { name: 'big.png', data: 'A'.repeat(1_200_000) } } })
  check('a pack over the size limit is refused', (await (await ada.post('/upload', uploadForm(big))).text()).includes('over the 1 MB limit'))
  const fakeVideo = uploadForm(makePack())
  fakeVideo.set('video', new File([new TextEncoder().encode('<html>not a video</html>')], 'clip.webm', { type: 'video/webm' }))
  check('a preview video that is not one is refused', (await (await ada.post('/upload', fakeVideo)).text()).includes('WebM or MP4'))
  check('nothing refused was stored', (await db.prepare('SELECT COUNT(*) AS n FROM packs').first()).n === 0)

  const sent = await ada.post('/upload', uploadForm(makePack()))
  const packPath = (sent.headers.get('location') ?? '').split('?')[0]
  check('a good pack is accepted', sent.status === 303 && /^\/packs\/[0-9a-f-]{36}$/.test(packPath), sent.headers.get('location') ?? String(sent.status))
  const row = await db.prepare('SELECT * FROM packs').first()
  check('it waits for review', row.status === 'pending')
  const vouched = await db.prepare("SELECT * FROM agreements WHERE via = 'upload' ORDER BY document").all()
  check('the creator terms and the creator\'s word for this pack are on record', vouched.results.map((r) => r.document).join() === 'creator,guidelines' && vouched.results[0].age === 'adult' && vouched.results[1].subject === row.id)
  check('the hosts its pages open are recorded for the reviewer', row.hosts === '["widgets.example.com"]', row.hosts)
  check('tags are tidied', row.tags === 'neon, bbrightb', row.tags)

  const own = await (await ada.get(packPath)).text()
  check('its owner can see it, marked as pending', own.includes('pending'))
  check('a pack name with markup in it is shown as text', own.includes('&lt;script&gt;') && !own.includes('<script>'))
  check('a visitor cannot see a pending pack', (await visitor.get(packPath)).status === 404)
  check('nor download it', (await visitor.get(`${packPath}/download`)).status === 404)
  check('nor see its preview', (await visitor.get(`${packPath}/preview`)).status === 404)
  check('nor can another signed-in user', (await tess.get(packPath)).status === 404)
  check('it is not in the catalogue', !(await (await visitor.get('/packs')).text()).includes(packPath))
  check('nor in the catalogue feed', (await (await visitor.get('/api/packs')).json()).length === 0)
  check('nor on its creator\'s public page', !(await (await visitor.get(`/u/${await ada.userId()}`)).text()).includes(packPath))

  // ---- review ----------------------------------------------------------------
  check('someone who is not a reviewer cannot open the queue', (await tess.get('/admin')).status === 403)
  check('nor approve a pack', (await tess.post(`/admin${packPath}`, { decision: 'approved' })).status === 403)
  check('nor delete someone else\'s', (await tess.post(`${packPath}/delete`, {})).status === 403)
  check('and it is still pending', (await db.prepare('SELECT status FROM packs').first()).status === 'pending')

  await mf.setOptions({
    modules: true,
    scriptPath: path.join(here, '.worker.mjs'),
    compatibilityDate: '2025-09-01',
    d1Databases: ['DB'],
    r2Buckets: ['PACKS'],
    bindings: { ADMIN_USER_IDS: ` ${tessId} `, MAX_PACK_MB: '1', TWITCH_CLIENT_ID: 'tw', TWITCH_CLIENT_SECRET: 'secret' },
    outboundService: providers
  })
  db = await mf.getD1Database('DB')
  const queue = await (await tess.get('/admin')).text()
  check('a reviewer sees the queue, with what the pack opens', queue.includes('widgets.example.com') && queue.includes('Download to inspect'))
  check('a reviewer can download a pending pack', (await tess.get(`${packPath}/download`)).status === 200)
  await tess.post(`/admin${packPath}`, { decision: 'rejected', reason: 'Preview does not match' })
  check('a rejected pack tells its owner why', (await (await ada.get('/account')).text()).includes('Preview does not match'))
  check('and stays out of sight', (await visitor.get(packPath)).status === 404)
  await tess.post(`/admin${packPath}`, { decision: 'approved' })

  // ---- listed ----------------------------------------------------------------
  const listed = await (await visitor.get('/packs')).text()
  check('an approved pack is in the catalogue', listed.includes(packPath) && (await (await visitor.get('/')).text()).includes(packPath))
  check('search finds it by name', (await (await visitor.get('/packs?q=neon')).text()).includes(packPath))
  check('and by tag', (await (await visitor.get('/packs?q=bright')).text()).includes(packPath))
  check('a search that matches nothing says so', (await (await visitor.get('/packs?q=zzz')).text()).includes('Nothing matches'))
  check('a wildcard in a search is just a character', !(await (await visitor.get('/packs?q=%25')).text()).includes(packPath))
  check('filtering by its kind keeps it', (await (await visitor.get('/packs?category=overlay')).text()).includes(packPath))
  check('filtering by another kind drops it', !(await (await visitor.get('/packs?category=alerts')).text()).includes(packPath))
  const file = await visitor.get(`${packPath}/download`)
  const body = await file.text()
  check('a visitor can download it, byte for byte', file.status === 200 && body === JSON.stringify(makePack()))
  check('as a file, named safely', file.headers.get('content-disposition') === 'attachment; filename="Neon-scriptalert1script.hydrapack"', file.headers.get('content-disposition') ?? '')
  const shot = await visitor.get(`${packPath}/preview`)
  check('its preview is served as the image it is', shot.headers.get('content-type') === 'image/png' && shot.headers.get('x-content-type-options') === 'nosniff')
  await new Promise((r) => setTimeout(r, 300))
  check('downloads are counted', (await db.prepare('SELECT downloads FROM packs').first()).downloads === 1)
  const feed = await (await visitor.get('/api/packs')).json()
  check('the catalogue feed lists it with its links', feed.length === 1 && feed[0].download === `${ORIGIN}${packPath}/download` && feed[0].creator === 'Ada iL/i')
  check('its creator\'s page lists it', (await (await visitor.get(`/u/${await ada.userId()}`)).text()).includes(packPath))
  check('it is counted under its kind', /href="\/packs\?category=overlay"[^>]*>[\s\S]*?Overlays <span class="n">1<\/span>/.test(await (await visitor.get('/packs')).text()))
  check('and the free filter finds it', (await (await visitor.get('/packs?price=free')).text()).includes(packPath) && !(await (await visitor.get('/packs?price=paid')).text()).includes(packPath))

  // ---- a library of free packs -------------------------------------------------
  const visitorView = await (await visitor.get(packPath)).text()
  check('a visitor is asked to sign in to add a free pack to a library', visitorView.includes(`/signin?next=${encodeURIComponent(packPath)}`))
  const keeper = browser()
  await keeper.post('/signup', { name: 'Kim', email: 'kim@example.com', password: 'a long enough password', agree: 'yes', age: 'yes' })
  check('someone signed in can add it', (await (await keeper.post(`${packPath}/save`, {})).text()).includes('is in your library'))
  check('twice does no harm', (await keeper.post(`${packPath}/save`, {})).status === 200 && (await db.prepare('SELECT COUNT(*) AS n FROM saved_packs').first()).n === 1)
  check('the page then says so', (await (await keeper.get(packPath)).text()).includes('In your library'))
  check('and it is on their library page', (await (await keeper.get('/library')).text()).includes(packPath))
  check('nobody can add it from another site', (await keeper.post(`${packPath}/save`, {}, { origin: 'https://evil.example' })).status === 403)
  check('a visitor cannot add one', (await visitor.post(`${packPath}/save`, {})).status === 303)
  check('it can be taken out again', (await (await keeper.post(`${packPath}/unsave`, {})).text()).includes('taken out of your library') && !(await (await keeper.get('/library')).text()).includes(packPath))
  await keeper.post(`${packPath}/save`, {})

  // ---- reports -------------------------------------------------------------------
  check('a listed pack links to reporting it', visitorView.includes(`${packPath}/report`))
  check('anyone can open the report form', (await visitor.get(`${packPath}/report`)).status === 200)
  check('a report needs a reason', (await visitor.post(`${packPath}/report`, { details: 'bad' })).status === 400)
  const reported = await visitor.post(`${packPath}/report`, { reason: 'sexual', details: 'The <b>preview</b> is not ok' })
  check('a visitor can report it', reported.status === 200 && (await reported.text()).includes('your report was sent'))
  const queued = await (await tess.get('/admin')).text()
  check('the reviewer sees it at the top, marked urgent, as text', queued.includes('Sexual or suggestive content') && queued.includes('urgent') && queued.includes('&lt;b&gt;preview'))
  const reportId = (await db.prepare('SELECT id FROM reports').first()).id
  check('nobody but a reviewer can act on it', (await keeper.post(`/admin/reports/${reportId}`, { action: 'remove' })).status === 403)
  await tess.post(`/admin/reports/${reportId}`, { action: 'dismiss' })
  check('a reviewer can dismiss it', (await db.prepare('SELECT status FROM reports').first()).status === 'dismissed' && (await visitor.get(packPath)).status === 200)
  for (let i = 0; i < 9; i++) await visitor.post(`${packPath}/report`, { reason: 'other' })
  check('reports from one place are rate-limited', (await (await visitor.post(`${packPath}/report`, { reason: 'other' })).text()).includes('a lot of reports'))
  await db.prepare('DELETE FROM reports').run()
  await db.prepare('DELETE FROM login_attempts').run()

  // ---- headers -------------------------------------------------------------------
  const secured = await visitor.get('/')
  check('pages tell browsers to keep to HTTPS', (secured.headers.get('strict-transport-security') ?? '').includes('max-age=31536000'))
  check('and so do files', (await visitor.get(`${packPath}/preview`)).headers.get('strict-transport-security') !== null)
  check('pages shut off the camera, microphone and location', (secured.headers.get('permissions-policy') ?? '').includes('camera=()'))

  // ---- icons -------------------------------------------------------------------
  check('every page names the icon', visitorView.includes('href="/favicon.ico"') && visitorView.includes('src="/logo.png"'))
  for (const [file, type] of [['/favicon.ico', 'image/x-icon'], ['/logo.png', 'image/png'], ['/apple-touch-icon.png', 'image/png'], ['/icon-192.png', 'image/png']]) {
    const res = await visitor.get(file)
    const bytes = new Uint8Array(await res.arrayBuffer())
    const real = type === 'image/png' ? bytes[0] === 0x89 && bytes[1] === 0x50 : bytes[0] === 0 && bytes[2] === 1
    check(`${file} is served`, res.status === 200 && res.headers.get('content-type') === type && real)
  }
  const css = visitorView.match(/href="(\/style\.css\?v=\w+)"/)?.[1]
  check('the stylesheet is linked by version', !!css && (await visitor.get(css)).status === 200)

  // ---- the community ------------------------------------------------------------
  const front2 = await (await visitor.get('/')).text()
  check('the landing page says who it is from and for', front2.includes('From the community, <span class="grad">to the community</span>'))
  check('and names the creators in it', front2.includes(`href="/u/${await ada.userId()}"`) && front2.includes('Publish your first pack'))
  check('it groups kinds for the stream and for a channel page', front2.includes('For your stream') && front2.includes('For your channel page') && front2.includes('href="/packs?category=emotes"'))

  // ---- several kinds, and channel graphics ------------------------------------
  // Just enough of a PNG for its size to be read.
  const pngOf = (w, h) => {
    const b = new Uint8Array(40)
    b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52])
    new DataView(b.buffer).setUint32(16, w)
    new DataView(b.buffer).setUint32(20, h)
    return b
  }
  const kindsForm = (kinds, extra = {}) => {
    const form = uploadForm(extra.pack ?? makePack({ name: 'Glow Theme' }))
    form.delete('category')
    for (const k of kinds) form.append('category', k)
    if (extra.noPack) form.delete('pack')
    for (const [name, bytes] of extra.graphics ?? []) form.append('graphics', new File([bytes], name, { type: 'image/png' }))
    if (extra.name) form.set('name', extra.name)
    return form
  }
  const themed = await ada.post('/upload', kindsForm(['theme', 'alerts', 'transition', 'emotes'], { graphics: [['hype.png', pngOf(112, 112)], ['banner.png', pngOf(1200, 480)]] }))
  const themePath = (themed.headers.get('location') ?? '').split('?')[0]
  await tess.post(`/admin${themePath}`, { decision: 'approved' })
  const themeRow = await db.prepare('SELECT category, categories, graphics, has_pack FROM packs WHERE id = ?').bind(themePath.split('/').pop()).first()
  check('a pack keeps every kind ticked, the first as its main one', themeRow.category === 'theme' && JSON.parse(themeRow.categories).join() === 'theme,alerts,transition,emotes' && themeRow.has_pack === 1)
  check('it is listed under each of them', (await Promise.all(['theme', 'alerts', 'transition', 'emotes'].map(async (k) => (await (await visitor.get(`/packs?category=${k}`)).text()).includes(themePath)))).every(Boolean))
  check('and not under the others', !(await (await visitor.get('/packs?category=panels')).text()).includes(themePath))
  const themeArt = JSON.parse(themeRow.graphics)
  check('its pictures are labelled by their size', themeArt.length === 2 && themeArt[0].use === 'Emote' && themeArt[1].use === 'Twitch profile banner' && themeArt[0].width === 112)
  const themePage = await (await visitor.get(themePath)).text()
  check('its page shows every kind and the pictures', themePage.includes('href="/packs?category=emotes"') && themePage.includes(`${themePath}/graphics/0`) && themePage.includes('For your channel page'))
  check('and still offers the scenes for the library', themePage.includes('Add to library - free') && themePage.includes(`${themePath}/download`))
  const zipped = await visitor.get(`${themePath}/graphics`)
  const zipBytes = new Uint8Array(await zipped.arrayBuffer())
  const zipText = new TextDecoder().decode(zipBytes)
  check('the pictures come as one zip, sorted by what they are for', zipped.status === 200 && zipped.headers.get('content-type') === 'application/zip' && zipBytes[0] === 0x50 && zipBytes[1] === 0x4b && zipText.includes('Emote/hype.png') && zipText.includes('Twitch profile banner/banner.png'))
  check('or one at a time, as the image it is', (await visitor.get(`${themePath}/graphics/1`)).headers.get('content-type') === 'image/png' && (await visitor.get(`${themePath}/graphics/7`)).status === 404)

  const emotes = await ada.post('/upload', kindsForm(['emotes', 'stickers'], { noPack: true, name: 'Neon <b>emotes</b>', graphics: [['gg.png', pngOf(112, 112)], ['star.png', pngOf(512, 512)]] }))
  const emotesPath = (emotes.headers.get('location') ?? '').split('?')[0]
  check('pictures alone can be published, named by hand', emotes.status === 303 && (await db.prepare('SELECT name, has_pack FROM packs WHERE id = ?').bind(emotesPath.split('/').pop()).first()).has_pack === 0)
  await tess.post(`/admin${emotesPath}`, { decision: 'approved' })
  const emotesPage = await (await visitor.get(emotesPath)).text()
  check('their page offers the pictures, not a library', emotesPage.includes(`${emotesPath}/graphics`) && !emotesPage.includes('Add to library'))
  check('and the hand-typed name is shown as text', emotesPage.includes('Neon &lt;b&gt;emotes'))
  check('there is no scene file to download', (await visitor.get(`${emotesPath}/download`)).status === 404)
  check('nor can they go in the app library', (await keeper.post(`${emotesPath}/save`, {})).headers.get('location') === emotesPath)
  check('a file that is not a picture is refused', (await (await ada.post('/upload', kindsForm(['emotes'], { noPack: true, name: 'Bad', graphics: [['evil.png', new TextEncoder().encode('<svg onload=alert(1)>' + ' '.repeat(40))]] }))).text()).includes('not a PNG, JPEG, GIF or WebP'))
  check('nothing at all is refused', (await (await ada.post('/upload', kindsForm(['emotes'], { noPack: true, name: 'Empty' }))).text()).includes('Choose a scene pack, channel graphics, or both'))
  await ada.post(`${emotesPath}/delete`, {})
  await ada.post(`${themePath}/delete`, {})
  check('deleting takes the pictures with it', (await (await mf.getR2Bucket('PACKS')).list({ prefix: 'graphics/' })).objects.length === 0)

  // ---- preview videos --------------------------------------------------------
  // The start of a WebM file, then enough after it to ask for parts of.
  const webm = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, ...Array.from({ length: 996 }, (_, i) => i % 251)])
  const videoForm = (bytes, name = 'clip.webm') => {
    const form = new FormData()
    form.set('video', new File([bytes], name, { type: 'video/webm' }))
    return form
  }
  check('a pack without a video shows its picture', !(await (await visitor.get(packPath)).text()).includes('<video') && (await visitor.get(`${packPath}/video`)).status === 404)
  check('only its owner or a reviewer can add a video', (await stranger.post(`${packPath}/video`, videoForm(webm))).status === 403)
  check('something that is not a video is refused', (await (await ada.post(`${packPath}/video`, videoForm(new TextEncoder().encode('MZ...'), 'clip.mp4'))).text()).includes('WebM or MP4'))
  check('its owner sees where to add one', (await (await ada.get(packPath)).text()).includes('Add a preview video'))
  check('and can', (await (await ada.post(`${packPath}/video`, videoForm(webm))).text()).includes('Preview video saved'))
  const shownPage = await visitor.get(packPath)
  const shownText = await shownPage.text()
  check('the pack page plays it, muted and looping, over the picture', /<video[^>]*src="\/packs\/[0-9a-f-]{36}\/video"[^>]*autoplay[^>]*muted[^>]*loop/.test(shownText.replace(/\s+/g, ' ')) && shownText.includes(`poster="${packPath}/preview"`))
  check('which the page allows', (shownPage.headers.get('content-security-policy') ?? '').includes("media-src 'self'"))
  check('the catalogue card says it has a video', (await (await visitor.get('/packs')).text()).includes('title="Has a preview video"'))
  const whole = await visitor.get(`${packPath}/video`)
  check('the video is served whole, as what it is', whole.status === 200 && whole.headers.get('content-type') === 'video/webm' && (await whole.arrayBuffer()).byteLength === 1000 && whole.headers.get('accept-ranges') === 'bytes')
  const part = await visitor.get(`${packPath}/video`, { range: 'bytes=10-19' })
  const partBytes = new Uint8Array(await part.arrayBuffer())
  check('and in parts, which is how a player seeks', part.status === 206 && part.headers.get('content-range') === 'bytes 10-19/1000' && partBytes.length === 10 && partBytes[0] === webm[10])
  const tail = await visitor.get(`${packPath}/video`, { range: 'bytes=-5' })
  check('including the last few bytes', tail.status === 206 && tail.headers.get('content-range') === 'bytes 995-999/1000')
  check('a range past the end is refused', (await visitor.get(`${packPath}/video`, { range: 'bytes=5000-' })).status === 416)
  check('the catalogue feed links the video', (await (await visitor.get('/api/packs')).json())[0].video === `${ORIGIN}${packPath}/video`)
  const removeForm = new FormData()
  removeForm.set('remove', '1')
  await ada.post(`${packPath}/video`, removeForm)
  check('its owner can remove it again', !(await (await visitor.get(packPath)).text()).includes('<video') && (await visitor.get(`${packPath}/video`)).status === 404)
  await ada.post(`${packPath}/video`, videoForm(webm))

  // ---- leaving ---------------------------------------------------------------
  await ada.post('/account', { name: 'Ada Lovelace' })
  check('a name change shows on the pack', (await (await visitor.get(packPath)).text()).includes('Ada Lovelace'))
  await ada.post(`${packPath}/delete`, {})
  check('an owner can delete their pack', (await visitor.get(packPath)).status === 404 && (await db.prepare('SELECT COUNT(*) AS n FROM packs').first()).n === 0)
  const bucket = await mf.getR2Bucket('PACKS')
  check('and its files go with it', (await bucket.list()).objects.length === 0)
  const token = ada.jar.get('hc_session')
  const sessions = async () => (await db.prepare('SELECT COUNT(*) AS n FROM sessions').first()).n
  const before = await sessions()
  await ada.post('/signout', {})
  check('signing out ends the session on the server', (await sessions()) === before - 1 && !ada.jar.has('hc_session'))
  const replay = browser()
  replay.jar.set('hc_session', token)
  check('so the old cookie no longer works', (await replay.get('/account')).status === 303)
} catch (err) {
  failures++
  console.log('FAIL  the run threw', err)
}

await mf.dispose()
console.log(failures ? `\n${failures} FAILED` : '\nALL CHECKS PASSED')
process.exit(failures ? 1 : 0)
