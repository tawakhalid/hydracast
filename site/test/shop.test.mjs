/**
 * Selling, owning and the desktop app's side of the site, end to end in
 * Miniflare with PayPal stood in for.
 *
 * The promises under test: nobody gets a paid pack without paying, paying for
 * one makes it yours on your account and nobody else's, the money is split as
 * stated, and a seller is paid once for each sale and never twice.
 */
import crypto from 'crypto'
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

const keys = crypto.generateKeyPairSync('ed25519')
const privateKey = keys.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64')

/** PayPal, as far as the Worker can tell, and a record of what it was asked. */
const paypal = { orders: new Map(), payouts: [], refunds: [], capture: 'ok', payout: 'ok', next: 1 }
const outbound = async (request) => {
  const url = new URL(request.url)
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  if (url.host !== 'api-m.sandbox.paypal.com') return json({}, 404)
  if (url.pathname === '/v1/oauth2/token') {
    return request.headers.get('authorization') === `Basic ${btoa('pp-id:pp-secret')}` ? json({ access_token: 'pp-token' }) : json({}, 401)
  }
  if (request.headers.get('authorization') !== 'Bearer pp-token') return json({}, 401)
  const body = await request.json().catch(() => ({}))
  if (url.pathname === '/v2/checkout/orders') {
    const id = `ORDER-${paypal.next++}`
    paypal.orders.set(id, body.purchase_units[0])
    paypal.context = body.payment_source.paypal.experience_context
    return json({ id, links: [{ rel: 'payer-action', href: `https://www.sandbox.paypal.com/checkoutnow?token=${id}` }] })
  }
  const capture = /^\/v2\/checkout\/orders\/([\w-]+)\/capture$/.exec(url.pathname)
  if (capture) {
    const unit = paypal.orders.get(capture[1])
    if (!unit || paypal.capture === 'declined') return json({ message: 'INSTRUMENT_DECLINED' }, 422)
    const amount = paypal.capture === 'short' ? { ...unit.amount, value: '0.01' } : unit.amount
    return json({
      status: 'COMPLETED',
      purchase_units: [
        {
          reference_id: unit.reference_id,
          payments: {
            captures: [
              {
                status: paypal.capture === 'pending' ? 'PENDING' : 'COMPLETED',
                id: `CAPTURE-${capture[1]}`,
                custom_id: paypal.capture === 'other' ? 'someone-else' : unit.custom_id,
                amount,
                seller_receivable_breakdown: { paypal_fee: { currency_code: 'USD', value: '0.59' } }
              }
            ]
          }
        }
      ]
    })
  }
  const refund = /^\/v2\/payments\/captures\/([\w-]+)\/refund$/.exec(url.pathname)
  if (refund) {
    paypal.refunds.push({ capture: refund[1], note: body.note_to_payer, requestId: request.headers.get('paypal-request-id') })
    return json({ id: `REFUND-${paypal.refunds.length}`, status: 'COMPLETED' })
  }
  if (url.pathname === '/v1/payments/payouts') {
    if (paypal.payout === 'fail') return json({ message: 'INSUFFICIENT_FUNDS' }, 422)
    paypal.payouts.push(body)
    return json({ batch_header: { payout_batch_id: `BATCH-${paypal.payouts.length}` } })
  }
  return json({}, 404)
}

const options = (admin = '') => ({
  modules: true,
  scriptPath: path.join(here, '.worker.mjs'),
  compatibilityDate: '2025-09-01',
  d1Databases: ['DB'],
  r2Buckets: ['PACKS'],
  bindings: {
    ADMIN_USER_IDS: admin,
    SALES: 'on',
    PAYPAL_CLIENT_ID: 'pp-id',
    PAYPAL_CLIENT_SECRET: 'pp-secret',
    LICENSE_PRIVATE_KEY: privateKey
  },
  outboundService: outbound
})
const mf = new Miniflare(options())
let db = await mf.getD1Database('DB')
const schema = ['0001_init.sql', '0002_shop.sql', '0003_preview_video.sql', '0004_saved_packs.sql', '0005_kinds_and_graphics.sql', '0006_agreements_reports_refunds.sql', '0007_screening.sql'].map((f) => fs.readFileSync(path.join(here, '..', 'migrations', f), 'utf-8')).join(';')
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
    }
  }
}

/** A copy of Hydracast: talks to the app API with a bearer token. */
function hydracast(deviceId, deviceName = 'Streaming PC') {
  let token = ''
  const call = (target, init = {}) =>
    mf.dispatchFetch(ORIGIN + target, {
      method: init.method ?? 'GET',
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json' },
      body: init.body === undefined ? undefined : typeof init.body === 'string' ? init.body : JSON.stringify(init.body)
    })
  return {
    call,
    get token() {
      return token
    },
    /** The whole sign-in: the app shows a code, its owner confirms it in their browser. */
    async signIn(owner) {
      const started = await (await call('/api/app/link/start', { method: 'POST', body: { deviceId, deviceName } })).json()
      const confirmed = await owner.post('/link', { code: started.code })
      const polled = await call('/api/app/link/poll', { method: 'POST', body: { pollToken: started.pollToken } })
      const body = await polled.json()
      if (polled.status === 200) token = body.token
      return { started, confirmed, polled, body }
    }
  }
}

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])
const packFile = JSON.stringify({
  format: 'hydracast-pack',
  version: 1,
  name: 'Neon Pro',
  author: 'Sela',
  description: 'The paid one',
  canvas: { width: 1920, height: 1080 },
  scenes: [{ id: 's', name: 'Main', sources: [{ id: 'i', kind: 'image', name: 'Logo', visible: true, locked: false, opacity: 1, x: 0, y: 0, width: 10, height: 10, path: 'asset:a1' }] }],
  transition: null,
  assets: { a1: { name: 'logo.png', data: 'AAAA' } }
})
const uploadForm = (price) => {
  const form = new FormData()
  form.set('pack', new File([packFile], 'neon.hydrapack'))
  form.set('preview', new File([png], 'shot.png', { type: 'image/png' }))
  form.set('category', 'theme')
  if (price !== undefined) form.set('price', price)
  form.set('rules', 'yes')
  form.set('creator', 'yes')
  form.set('creatorAge', 'adult')
  return form
}
const one = (sql, ...args) => db.prepare(sql).bind(...args).first()

try {
  const seller = browser()
  const sellerId = await seller.signUp('Sela')
  const buyer = browser()
  const buyerId = await buyer.signUp('Bo')
  const other = browser()
  await other.signUp('Otto')
  const admin = browser()
  const adminId = await admin.signUp('Rev')
  await mf.setOptions(options(adminId))
  db = await mf.getD1Database('DB')

  // ---- pricing ---------------------------------------------------------------
  check('a price is not offered to someone who cannot be paid', !(await (await seller.get('/upload')).text()).includes('name="price"'))
  check('nor accepted from them', (await (await seller.post('/upload', uploadForm('9.99'))).text()).includes('PayPal address'))
  check('a PayPal address that is not one is refused', (await (await seller.post('/account/paypal', { paypal: 'nope' })).text()).includes('does not look like'))
  check(
    'being paid needs the seller to confirm they are an adult and accept the creator terms',
    (await (await seller.post('/account/paypal', { paypal: 'Sela@PayPal.example' })).text()).includes('18 or older') &&
      !(await one('SELECT paypal_email FROM users WHERE id = ?', sellerId)).paypal_email
  )
  await seller.post('/account/paypal', { paypal: 'Sela@PayPal.example', adult: 'yes' })
  const payoutsRecord = await one("SELECT * FROM agreements WHERE via = 'payouts'")
  check(
    'which goes on the record, signed by the site',
    payoutsRecord?.document === 'creator' && payoutsRecord.age === 'adult' &&
      crypto.verify(null, Buffer.from(payoutsRecord.statement), keys.publicKey, Buffer.from(payoutsRecord.signature, 'base64'))
  )
  check(
    'so a changed record would not verify',
    !crypto.verify(null, Buffer.from(payoutsRecord.statement.replace('adult', 'guardian')), keys.publicKey, Buffer.from(payoutsRecord.signature, 'base64'))
  )
  const jwk = keys.publicKey.export({ format: 'jwk' })
  check('and the public key to check it with is published', (await (await browser().get('/legal')).text()).includes(jwk.x))
  check('the PayPal address is saved', (await one('SELECT paypal_email FROM users WHERE id = ?', sellerId)).paypal_email === 'sela@paypal.example')
  check('now a price is offered', (await (await seller.get('/upload')).text()).includes('name="price"'))
  for (const bad of ['0.50', '501', 'abc', '-5', '9.999']) {
    const refused = await seller.post('/upload', uploadForm(bad))
    check(`a price of "${bad}" is refused`, refused.status === 400)
  }
  const sent = await seller.post('/upload', uploadForm('9.99'))
  const packPath = (sent.headers.get('location') ?? '').split('?')[0]
  const packId = packPath.split('/').pop()
  check('a priced pack is accepted', sent.status === 303 && (await one('SELECT price_cents FROM packs')).price_cents === 999)
  await admin.post(`/admin${packPath}`, { decision: 'approved' })

  // ---- not yours until paid for ----------------------------------------------
  const visitor = browser()
  const shown = await (await visitor.get(packPath)).text()
  check('a paid pack shows its price and a buy button', shown.includes('Buy for 9.99 USD') && !shown.includes(`${packPath}/download`))
  check('its file cannot be downloaded from the site', (await visitor.get(`${packPath}/download`)).status === 404)
  check('not even by someone signed in', (await buyer.get(`${packPath}/download`)).status === 404)
  check('the catalogue feed gives no download link for it', (await (await visitor.get('/api/packs')).json())[0].download === null)
  check('buying needs an account', (await visitor.post(`${packPath}/buy`, {})).headers.get('location').startsWith('/signin'))
  check('its creator can still fetch their own file', (await seller.get(`${packPath}/download`)).status === 200)

  // ---- buying ----------------------------------------------------------------
  const bought = await buyer.post(`${packPath}/buy`, {})
  const approve = bought.headers.get('location') ?? ''
  const order = new URL(approve).searchParams.get('token')
  const purchase = await one('SELECT * FROM purchases')
  check('buying sends the buyer to PayPal', bought.status === 303 && approve.startsWith('https://www.sandbox.paypal.com/'))
  check('PayPal is asked for the pack\'s price', paypal.orders.get(order).amount.value === '9.99' && paypal.orders.get(order).amount.currency_code === 'USD')
  check('and told to come back to this purchase', paypal.context.return_url === `${ORIGIN}/purchases/${purchase.id}/return`)
  check('starting to buy is not owning', purchase.status === 'created' && !(await (await buyer.get('/library')).text()).includes(packPath))

  check('coming back without PayPal\'s order is refused', (await buyer.get(`/purchases/${purchase.id}/return?token=ORDER-999`)).status === 400)
  check('someone else cannot finish the purchase for themselves', (await other.get(`/purchases/${purchase.id}/return?token=${order}`)).status === 404)
  for (const [mode, label] of [['declined', 'a declined payment'], ['short', 'a payment for less than the price'], ['pending', 'a payment not yet completed'], ['other', 'a payment for a different purchase']]) {
    paypal.capture = mode
    const res = await buyer.get(`/purchases/${purchase.id}/return?token=${order}`)
    check(`${label} adds nothing to the library`, res.status === 400 && (await one('SELECT status FROM purchases')).status === 'created')
  }
  paypal.capture = 'ok'
  const done = await buyer.get(`/purchases/${purchase.id}/return?token=${order}`)
  check('a completed payment lands in the library', done.status === 303 && done.headers.get('location') === `/library?bought=${packId}`)
  const paid = await one('SELECT * FROM purchases')
  check('the sale is recorded as paid', paid.status === 'paid' && paid.paid_at > 0)
  check(
    'the price is split: PayPal\'s fee, 10% commission, the rest to the seller',
    paid.fee_cents === 59 && paid.commission_cents === 100 && paid.tax_cents === 0 && paid.seller_cents === 840,
    `${paid.fee_cents}/${paid.commission_cents}/${paid.tax_cents}/${paid.seller_cents}`
  )
  check('the library shows it', (await (await buyer.get('/library')).text()).includes(packPath))
  check('its page now says it is owned', (await (await buyer.get(packPath)).text()).includes('In your library'))
  check('reloading the return page does not buy it twice', (await buyer.get(`/purchases/${purchase.id}/return?token=${order}`)).status === 303 && (await one('SELECT COUNT(*) AS n FROM purchases')).n === 1)
  check('nor does pressing buy again', (await buyer.post(`${packPath}/buy`, {})).headers.get('location') === '/library')
  check('owning it still does not make it a file on the site', (await buyer.get(`${packPath}/download`)).status === 404)
  check('a creator cannot buy their own pack', (await seller.post(`${packPath}/buy`, {})).headers.get('location') === '/library')

  const cancelled = await other.post(`${packPath}/buy`, {})
  const cancelId = (await one("SELECT id FROM purchases WHERE status = 'created'")).id
  await other.get(`/purchases/${cancelId}/cancel`)
  check('a cancelled payment leaves nothing behind', cancelled.status === 303 && (await one('SELECT COUNT(*) AS n FROM purchases')).n === 1)

  // ---- signing the app in ----------------------------------------------------
  const app = hydracast('device-aaaaaaaa')
  check('the app is nobody until it signs in', (await app.call('/api/app/me')).status === 401)
  const started = await (await app.call('/api/app/link/start', { method: 'POST', body: { deviceId: 'device-aaaaaaaa', deviceName: 'Streaming <PC>' } })).json()
  check('the app is given a short code and where to confirm it', /^[A-Z2-9]{8}$/.test(started.code) && started.verifyUrl === `${ORIGIN}/link?code=${started.code}`)
  check('nothing happens until its owner confirms', (await app.call('/api/app/link/poll', { method: 'POST', body: { pollToken: started.pollToken } })).status === 202)
  check('a visitor is asked to sign in before confirming', (await visitor.get(`/link?code=${started.code}`)).headers.get('location').startsWith('/signin'))
  const asking = await (await buyer.get(`/link?code=${started.code}`)).text()
  check('the owner is shown which PC is asking, as text', asking.includes('Streaming PC') && !asking.includes('<PC>'))
  check('a made-up code is refused', (await buyer.get('/link?code=ZZZZZZZZ')).status === 400)
  check('a guessed poll token gets nothing', (await app.call('/api/app/link/poll', { method: 'POST', body: { pollToken: 'guess' } })).status === 410)
  const linked = await app.signIn(buyer)
  check('once confirmed, the app is signed in as that account', linked.polled.status === 200 && linked.body.user.id === buyerId && (await (await app.call('/api/app/me')).json()).user.name === 'Bo')
  check('only a hash of the app\'s token is stored', !(await one('SELECT token_hash FROM app_tokens')).token_hash.includes(app.token))
  check('a code works once', (await app.call('/api/app/link/poll', { method: 'POST', body: { pollToken: linked.started.pollToken } })).status === 410)

  // ---- what the app is given -------------------------------------------------
  const library = await (await app.call('/api/app/library')).json()
  check('the app sees what the account owns', library.packs.length === 1 && library.packs[0].id === packId && library.packs[0].paid && !library.packs[0].mine)
  const delivered = await app.call(`/api/app/packs/${packId}`)
  const body = await delivered.text()
  check('an owner is given the pack, byte for byte', delivered.status === 200 && body === packFile)
  const statement = atob(delivered.headers.get('x-hydracast-licence'))
  const licence = JSON.parse(statement)
  const signature = Buffer.from(delivered.headers.get('x-hydracast-signature'), 'base64')
  check('with a licence naming the account, the pack and the PC', licence.user === buyerId && licence.pack === packId && licence.device === 'device-aaaaaaaa')
  const days = (licence.expires - licence.issued) / 86400000
  check('good for a week', days === 7, `${days} days`)
  check('signed by the site', crypto.verify(null, Buffer.from(statement), keys.publicKey, signature))
  check('so an altered licence does not verify', !crypto.verify(null, Buffer.from(statement.replace(buyerId, sellerId)), keys.publicKey, signature))

  const stranger = hydracast('device-bbbbbbbb')
  await stranger.signIn(other)
  check('an account that did not buy it is refused the pack', (await stranger.call(`/api/app/packs/${packId}`)).status === 403)
  check('and sees an empty library', (await (await stranger.call('/api/app/library')).json()).packs.length === 0)
  const renewed = await (await app.call('/api/app/licences', { method: 'POST', body: { packs: [packId, '00000000-0000-0000-0000-000000000000'] } })).json()
  check('licences are renewed for what is owned and refused for what is not', !!renewed.licences[packId] && renewed.revoked.length === 1)
  check('the stranger gets no licence for it', (await (await stranger.call('/api/app/licences', { method: 'POST', body: { packs: [packId] } })).json()).revoked[0] === packId)

  // ---- free packs added to a library on the site -----------------------------
  const freeSent = await seller.post('/upload', uploadForm())
  const freePath = (freeSent.headers.get('location') ?? '').split('?')[0]
  const freeId = freePath.split('/').pop()
  check('a pack waiting for review cannot be added to a library', (await other.post(`${freePath}/save`, {})).status === 404)
  await admin.post(`/admin${freePath}`, { decision: 'approved' })
  check('a paid pack cannot be added for nothing', (await other.post(`${packPath}/save`, {})).status === 303 && (await (await stranger.call('/api/app/library')).json()).packs.length === 0)
  await other.post(`${freePath}/save`, {})
  const kept = (await (await stranger.call('/api/app/library')).json()).packs
  check('a free pack added on the site is in the app\'s library', kept.length === 1 && kept[0].id === freeId && !kept[0].paid && !kept[0].mine)
  check('and the app is given it', (await stranger.call(`/api/app/packs/${freeId}`)).status === 200)
  await seller.post(`${freePath}/delete`, {})
  check('a deleted pack leaves every library', (await one('SELECT COUNT(*) AS n FROM saved_packs')).n === 0 && (await (await stranger.call('/api/app/library')).json()).packs.length === 0)

  // ---- how many PCs ----------------------------------------------------------
  const second = hydracast('device-cccccccc', 'Laptop')
  const third = hydracast('device-dddddddd', 'Second PC')
  const fourth = hydracast('device-eeeeeeee', 'One too many')
  await second.signIn(buyer)
  await third.signIn(buyer)
  const refused = await fourth.signIn(buyer)
  check('a fourth PC is refused', refused.polled.status === 202 && (await refused.confirmed.text()).includes('already signed in on 3 PCs'))
  const again = hydracast('device-aaaaaaaa')
  check('signing in again on the same PC takes no extra place', (await again.signIn(buyer)).polled.status === 200 && (await one('SELECT COUNT(*) AS n FROM app_tokens WHERE user_id = ?', buyerId)).n === 3)
  check('and retires that PC\'s old token', (await app.call('/api/app/me')).status === 401)
  check('the account page lists the PCs', (await (await buyer.get('/account')).text()).includes('Laptop'))
  await buyer.post('/account/devices', { device: 'device-cccccccc' })
  check('a PC signed out from the site stops working at once', (await second.call('/api/app/me')).status === 401)
  check('which frees a place', (await fourth.signIn(buyer)).polled.status === 200)
  await third.call('/api/app/signout', { method: 'POST', body: {} })
  check('the app can sign itself out', (await third.call('/api/app/me')).status === 401)

  // ---- scenes kept with the account ------------------------------------------
  check('nothing is saved to begin with', (await again.call('/api/app/studio')).status === 404)
  const studio = JSON.stringify({ scenes: [{ id: 'a', name: 'Mine', sources: [] }], activeSceneId: 'a' })
  const saved = await again.call('/api/app/studio', { method: 'PUT', body: studio })
  check('the app can save its scenes', saved.status === 200 && (await saved.json()).saved > 0)
  const loaded = await fourth.call('/api/app/studio')
  check('another PC on the same account gets them back', (await loaded.text()) === studio && loaded.headers.get('x-hydracast-device') === 'device-aaaaaaaa')
  check('another account does not', (await stranger.call('/api/app/studio')).status === 404)
  check('something that is not a studio is refused', (await again.call('/api/app/studio', { method: 'PUT', body: '{"scenes":"no"}' })).status === 400)
  check('and so is something enormous', (await again.call('/api/app/studio', { method: 'PUT', body: JSON.stringify({ scenes: [], pad: 'x'.repeat(2_200_000) }) })).status === 413)

  // ---- earlier versions of the scenes ----------------------------------------
  const versions = async (pc) => (await (await pc.call('/api/app/studio/versions')).json()).versions
  const scenesNamed = (...names) => JSON.stringify({ scenes: names.map((name, i) => ({ id: `s${i}`, name, sources: [] })), activeSceneId: 's0' })
  const put = (pc, body, manual = false) =>
    mf.dispatchFetch(ORIGIN + '/api/app/studio', {
      method: 'PUT',
      headers: { authorization: `Bearer ${pc.token}`, 'content-type': 'application/json', ...(manual ? { 'x-hydracast-backup': 'manual' } : {}) },
      body
    })
  let listed = await versions(again)
  check('a save is kept as a version', listed.length === 1 && listed[0].kind === 'auto' && listed[0].scenes === 1 && listed[0].deviceName === 'Streaming PC')
  await put(again, scenesNamed('Mine', 'Pause'))
  listed = await versions(again)
  check('saves made while editing update that version instead of piling up', listed.length === 1 && listed[0].scenes === 2)
  await put(again, scenesNamed('Mine', 'Pause', 'End'), true)
  check('a backup asked for by hand starts a version of its own', (listed = await versions(again)).length === 2 && listed[0].kind === 'manual')
  await put(again, scenesNamed('Mine'))
  check('and the next automatic save does not overwrite it', (listed = await versions(again)).length === 3 && listed[1].kind === 'manual' && listed[1].scenes === 3)
  await put(fourth, scenesNamed('Laptop'))
  check('another PC\'s save is a version of its own', (await versions(again)).length === 4)
  const older = await again.call(`/api/app/studio/versions/${listed[1].id}`)
  check('an earlier version can be fetched whole', older.status === 200 && (await older.text()) === scenesNamed('Mine', 'Pause', 'End'))
  check('but not by another account', (await stranger.call(`/api/app/studio/versions/${listed[1].id}`)).status === 404 && (await versions(stranger)).length === 0)
  check('the latest is still where older copies of the app look', (await (await again.call('/api/app/studio')).text()) === scenesNamed('Laptop'))
  for (let i = 0; i < 12; i++) await put(again, scenesNamed(`Take ${i}`), true)
  listed = await versions(again)
  check('only the last ten versions are kept, newest first', listed.length === 10 && JSON.parse(await (await again.call(`/api/app/studio/versions/${listed[0].id}`)).text()).scenes[0].name === 'Take 11' && listed.every((v, i) => !i || v.id < listed[i - 1].id))

  // A backup saved before versions existed becomes the first of them.
  const bucket = await mf.getR2Bucket('PACKS')
  const strangerId = (await (await stranger.call('/api/app/me')).json()).user.id
  await bucket.put(`studio/${strangerId}.json`, scenesNamed('Before', 'Pause'), { customMetadata: { saved: String(Date.now() - 86_400_000), device: 'device-old' } })
  await put(stranger, scenesNamed('After'))
  listed = await versions(stranger)
  check('the backup kept before versions existed is not lost to the next save', listed.length === 2 && listed[1].kind === 'earlier' && listed[1].scenes === 2 && listed[0].scenes === 1)

  // ---- taking a pack off sale ------------------------------------------------
  await seller.post(`${packPath}/delete`, {})
  check('a pack with buyers is taken off sale, not destroyed', (await one('SELECT status FROM packs')).status === 'withdrawn')
  check('it leaves the catalogue', !(await (await visitor.get('/packs')).text()).includes(packPath) && (await visitor.get(packPath)).status === 404)
  check('it cannot be bought any more', (await other.post(`${packPath}/buy`, {})).status === 404)
  check('but whoever bought it keeps it', (await again.call(`/api/app/packs/${packId}`)).status === 200 && (await buyer.get(packPath)).status === 200)

  // ---- orders and receipts ---------------------------------------------------
  const orders = await (await buyer.get('/orders')).text()
  const number = `HC-${purchase.id.slice(0, 8).toUpperCase()}`
  check('a buyer\'s orders list the purchase with an order number', orders.includes(number) && orders.includes('9.99 USD') && orders.includes('Neon Pro'))
  const receiptPage = await (await buyer.get(`/orders/${purchase.id}`)).text()
  check('the receipt says what was bought, from whom, for how much and how', receiptPage.includes(`Receipt ${number}`) && receiptPage.includes('Sela') && receiptPage.includes('9.99 USD') && receiptPage.includes(order))
  check('a buyer\'s receipt does not show the seller\'s cut', !receiptPage.includes('commission'))
  const sale = await (await seller.get(`/orders/${purchase.id}`)).text()
  check('the seller sees the same order with how the price was divided', sale.includes(`Sale ${number}`) && sale.includes('0.59 USD') && sale.includes('1.00 USD') && sale.includes('8.40 USD'))
  check('and it is in their list of sales', (await (await seller.get('/orders')).text()).includes(number))
  check('nobody else can open the order', (await other.get(`/orders/${purchase.id}`)).status === 404 && (await visitor.get(`/orders/${purchase.id}`)).status === 303)
  check('a reviewer can', (await admin.get(`/orders/${purchase.id}`)).status === 200)
  check('an abandoned payment is not an order', !(await (await other.get('/orders')).text()).includes('HC-'))

  // ---- paying sellers --------------------------------------------------------
  check('the capture is kept for refunds', (await one('SELECT paypal_capture FROM purchases WHERE id = ?', purchase.id)).paypal_capture === `CAPTURE-${order}`)
  check('a new sale is held before it can be paid out', (await (await seller.get('/account')).text()).includes('8.40 USD still in the 30-day hold'))
  check('someone who is not a reviewer cannot pay anyone', (await other.post(`/admin/payouts/${sellerId}`, {})).status === 403 && paypal.payouts.length === 0)
  check('a held sale cannot be paid yet', (await (await admin.post(`/admin/payouts/${sellerId}`, {})).text()).includes('less than 10.00 USD ready') && paypal.payouts.length === 0)
  const month = 31 * 86400000
  await db.prepare('UPDATE purchases SET paid_at = paid_at - ?').bind(month).run()
  check('nor one past the hold that is under the minimum payout', (await (await admin.post(`/admin/payouts/${sellerId}`, {})).text()).includes('less than 10.00 USD ready') && paypal.payouts.length === 0)
  // A second, older sale - by hand, as the pack is off sale now - takes the seller past the minimum.
  const ottoId = (await one('SELECT id FROM users WHERE name = ?', 'Otto')).id
  await db
    .prepare(
      `INSERT INTO purchases (id, user_id, pack_id, seller_id, price_cents, fee_cents, commission_cents, seller_cents, status, created_at, paid_at, paypal_capture)
       VALUES ('old-sale', ?, ?, ?, 500, 50, 50, 400, 'paid', ?, ?, 'CAPTURE-OLD')`
    )
    .bind(ottoId, packId, sellerId, Date.now() - month, Date.now() - month)
    .run()
  check('the reviewer sees who is owed and what is ready', (await (await admin.get('/admin')).text()).includes('12.40 USD'))
  paypal.payout = 'fail'
  const failed = await (await admin.post(`/admin/payouts/${sellerId}`, {})).text()
  check('a payout PayPal refuses leaves the money owed', failed.includes('failed') && (await one('SELECT COUNT(*) AS n FROM purchases WHERE payout_id IS NOT NULL')).n === 0)
  paypal.payout = 'ok'
  await admin.post(`/admin/payouts/${sellerId}`, {})
  const item = paypal.payouts[0]?.items[0]
  check('a payout sends the seller\'s share to their PayPal address', item?.receiver === 'sela@paypal.example' && item?.amount.value === '12.40' && item?.amount.currency === 'USD')
  check('and marks the sale as settled', (await one('SELECT payout_id FROM purchases')).payout_id !== null && (await one("SELECT status FROM payouts WHERE status = 'sent'")).status === 'sent')
  await admin.post(`/admin/payouts/${sellerId}`, {})
  check('paying again sends nothing more', paypal.payouts.length === 1)
  check('the seller sees it as paid', (await (await seller.get('/account')).text()).includes('12.40 USD paid so far'))

  // ---- refunds -----------------------------------------------------------------
  check('only a reviewer can refund', (await buyer.post(`/orders/${purchase.id}/refund`, {})).status === 403 && paypal.refunds.length === 0)
  check('a reviewer is offered the refund on the order', (await (await admin.get(`/orders/${purchase.id}`)).text()).includes(`/orders/${purchase.id}/refund`))
  const refunded = await admin.post(`/orders/${purchase.id}/refund`, { reason: 'Did not work' })
  check(
    'a refund goes through PayPal against the captured payment, once',
    refunded.status === 200 && paypal.refunds.length === 1 && paypal.refunds[0].capture === `CAPTURE-${order}` && paypal.refunds[0].requestId === `refund-${purchase.id}`
  )
  check('the sale is marked refunded', (await one('SELECT status FROM purchases WHERE id = ?', purchase.id)).status === 'refunded')
  check("and the pack leaves the buyer's library", (await again.call(`/api/app/packs/${packId}`)).status === 403)
  const owedBack = await one('SELECT * FROM adjustments')
  check('a seller already paid for it owes their share back', owedBack?.cents === -840 && owedBack.seller_id === sellerId)
  check('refunding twice does nothing', (await admin.post(`/orders/${purchase.id}/refund`, {})).status === 400 && paypal.refunds.length === 1)
  check('what is owed back shows to the reviewer', (await (await admin.get('/admin')).text()).includes('<td class="n">8.40 USD</td>'))
} catch (err) {
  failures++
  console.log('FAIL  the run threw', err)
}

await mf.dispose()
console.log(failures ? `\n${failures} FAILED` : '\nALL CHECKS PASSED')
process.exit(failures ? 1 : 0)
