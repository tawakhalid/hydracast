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
  if (url.host === 'mail.test') {
    outbox.push(JSON.parse(await request.text()))
    return json({})
  }
  return json({}, 404)
}

/** Everything the site has emailed, oldest first. */
const outbox = []
/** The next mail sent, waiting a little for it: the site sends after it has answered. */
const nextMail = async (wait = 3000) => {
  const until = Date.now() + wait
  while (!outbox.length && Date.now() < until) await new Promise((r) => setTimeout(r, 25))
  return outbox.shift()
}

/** Cloudflare Email Service as far as the Worker can tell: what it sends goes to `outbox`. */
const MAILER = `export default (env) => ({
  async send(message) {
    await env.OUTBOX.fetch('https://mail.test/send', { method: 'POST', body: JSON.stringify(message) })
    return { messageId: 'test' }
  }
})`

const options = (bindings, mail = true) => ({
  workers: [
    {
      name: 'site',
      modules: true,
      scriptPath: path.join(here, '.worker.mjs'),
      compatibilityDate: '2025-09-01',
      d1Databases: ['DB'],
      r2Buckets: ['PACKS'],
      bindings,
      outboundService: providers,
      ...(mail ? { wrappedBindings: { EMAIL: 'mailer' } } : {})
    },
    { name: 'mailer', modules: true, script: MAILER, serviceBindings: { OUTBOX: providers } }
  ]
})

const mf = new Miniflare(
  options({
    ADMIN_USER_IDS: '',
    MAX_PACK_MB: '1',
    TWITCH_CLIENT_ID: 'tw',
    TWITCH_CLIENT_SECRET: 'secret',
    GOOGLE_CLIENT_ID: 'go',
    GOOGLE_CLIENT_SECRET: 'secret',
    KICK_CLIENT_ID: 'ki',
    KICK_CLIENT_SECRET: 'secret'
  })
)

let db = await mf.getD1Database('DB')
const schema = ['0001_init.sql', '0002_shop.sql', '0003_preview_video.sql', '0004_password_resets.sql'].map((f) => fs.readFileSync(path.join(here, '..', 'migrations', f), 'utf-8')).join(';')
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
    async oauth(name, who, next = '/') {
      const start = await send(`/auth/${name}?next=${encodeURIComponent(next)}`)
      const state = new URL(start.headers.get('location')).searchParams.get('state')
      return send(`/auth/${name}/callback?code=${who}&state=${state}`)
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
  check('pages forbid scripts outright', (home.headers.get('content-security-policy') ?? '').includes("default-src 'none'"))
  check('every provider with credentials is offered', ['Twitch', 'Google', 'Kick'].every((p) => homeText.length && true) && (await (await visitor.get('/signin')).text()).match(/Continue with/g)?.length === 3)
  check('publishing asks a visitor to sign in', (await visitor.get('/upload')).headers.get('location') === '/signin?next=%2Fupload')
  check('so does the account page', (await visitor.get('/account')).status === 303)
  check('the review queue is not shown to a visitor', (await visitor.get('/admin')).status === 303)

  // ---- email accounts --------------------------------------------------------
  const ada = browser()
  const weak = await ada.post('/signup', { name: 'Ada', email: 'ada@example.com', password: 'short' })
  check('a short password is refused', weak.status === 400)
  const made = await ada.post('/signup', { name: 'Ada <i>L</i>', email: ' Ada@Example.com ', password: 'correct horse battery', next: '/upload' })
  check('signing up signs you in and goes where you were headed', made.status === 303 && made.headers.get('location') === '/upload' && ada.jar.has('hc_session'))
  const cookie = made.headers.getSetCookie().find((c) => c.startsWith('hc_session')) ?? ''
  check('the session cookie is HttpOnly, Secure and SameSite', /HttpOnly/.test(cookie) && /Secure/.test(cookie) && /SameSite=Lax/.test(cookie))
  const stored = await db.prepare('SELECT email, password, name FROM users').first()
  check('the password is stored hashed, never as typed', stored.password.startsWith('pbkdf2$100000$') && !stored.password.includes('horse'))
  check('the email is normalised', stored.email === 'ada@example.com')
  check('angle brackets are kept out of names', stored.name === 'Ada iL/i', stored.name)
  const session = await db.prepare('SELECT token_hash FROM sessions').first()
  check('only a hash of the session token is stored', session.token_hash !== ada.jar.get('hc_session'))
  check('the same email cannot be registered twice', (await browser().post('/signup', { name: 'X', email: 'ada@example.com', password: 'another long one' })).status === 400)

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

  // ---- forgotten passwords ---------------------------------------------------
  check('the sign-in page offers a reset', (await (await browser().get('/signin')).text()).includes('href="/forgot"'))
  const forgetful = browser()
  const asked = await forgetful.post('/forgot', { email: ' ADA@example.com ' })
  const mail = await nextMail()
  check('asking sends a link to the address', (await asked.text()).includes('is on its way') && mail?.to === 'ada@example.com')
  const link = /https:\/\/packs\.test\/reset\?token=([\w-]+)/.exec(mail?.text ?? '')
  const resetToken = link?.[1] ?? ''
  check('from the site, in text and html', mail?.from?.email === 'no-reply@packs.test' && !!link && mail.html.includes(link[0]))
  check('naming the account, escaped in the html', mail?.html.includes('Ada iL/i') && !mail.html.includes('<i>'))
  const unknownAsk = await (await browser().post('/forgot', { email: 'nobody@example.com' })).text()
  check('an unknown address gets the same answer, and no mail', unknownAsk.includes('is on its way') && (await nextMail(300)) === undefined)
  check('only a hash of the link is kept', (await db.prepare('SELECT token_hash FROM password_resets').first()).token_hash !== resetToken)
  check('a made-up link does not open the form', (await forgetful.get('/reset?token=made-up')).status === 400)
  const resetForm = await forgetful.get(`/reset?token=${resetToken}`)
  check('the real one does', resetForm.status === 200 && (await resetForm.text()).includes(`value="${resetToken}"`))
  check('a short new password is refused', (await forgetful.post('/reset', { token: resetToken, password: 'short' })).status === 400)
  const saved = await forgetful.post('/reset', { token: resetToken, password: 'a brand new password' })
  check('the new password is saved and signs you in', saved.status === 303 && saved.headers.get('location') === '/account?reset=1' && forgetful.jar.has('hc_session'))
  check('saying so', (await (await forgetful.get('/account?reset=1')).text()).includes('Your new password is saved'))
  check('every other session is ended', (await back.get('/account')).status === 303 && (await ada.get('/account')).status === 303)
  check('the old password stops working', (await browser().post('/signin', { email: 'ada@example.com', password: 'correct horse battery' })).status === 400)
  check('a link works only once', (await browser().post('/reset', { token: resetToken, password: 'yet another password' })).status === 400)
  await ada.post('/signin', { email: 'ada@example.com', password: 'a brand new password' })
  check('and the new password signs in', (await ada.get('/account')).status === 200)

  await browser().post('/forgot', { email: 'ada@example.com' })
  const first = /token=([\w-]+)/.exec((await nextMail())?.text ?? '')?.[1]
  await browser().post('/forgot', { email: 'ada@example.com' })
  const second = /token=([\w-]+)/.exec((await nextMail())?.text ?? '')?.[1]
  check('asking again replaces the last link', (await browser().get(`/reset?token=${first}`)).status === 400 && (await browser().get(`/reset?token=${second}`)).status === 200)
  await db.prepare('UPDATE password_resets SET expires_at = ?').bind(Date.now() - 1).run()
  check('a link runs out after an hour', (await browser().post('/reset', { token: second, password: 'a late new password' })).status === 400)
  let refused = null
  for (let i = 0; i < 6 && !refused; i++) {
    const res = await browser().post('/forgot', { email: 'ada@example.com' })
    if (res.status === 429) refused = res
  }
  check('asking over and over is cut off', refused && (await refused.text()).includes('Too many attempts'))
  outbox.length = 0
  await db.prepare('DELETE FROM login_attempts').run()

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

  // From here the site has no mail service.
  await mf.setOptions(options({ ADMIN_USER_IDS: ` ${tessId} `, MAX_PACK_MB: '1', TWITCH_CLIENT_ID: 'tw', TWITCH_CLIENT_SECRET: 'secret' }, false))
  db = await mf.getD1Database('DB')
  check('without mail, the sign-in page offers no reset', !(await (await visitor.get('/signin')).text()).includes('href="/forgot"'))
  const noMail = await visitor.post('/forgot', { email: 'ada@example.com' })
  check('and asking for one says it is not set up, sending nothing', (await noMail.text()).includes('not set up on this site yet') && (await nextMail(300)) === undefined)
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
  check('the catalogue card says it has a video', (await (await visitor.get('/packs')).text()).includes('&#9654; Video'))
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
