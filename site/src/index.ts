/**
 * The Hydracast pack library.
 *
 * Streamers browse and download packs; anyone signed in can publish one, and
 * nothing is listed until it has been approved. One Worker serves the pages,
 * keeps accounts and the catalogue in D1, and the pack files in R2.
 *
 * A pack is checked here with the same code Hydracast installs it with, so
 * what the site lists is what the app will accept.
 */
import { PACK_EXTENSION, readPack } from '../../src/shared/pack'
import type { Pack } from '../../src/shared/pack'
import type { ProviderName } from './auth'
import {
  beginOAuth,
  checkPassword,
  cleanName,
  clearFailures,
  clearOAuthCookie,
  currentViewer,
  enabledProviders,
  endSession,
  finishOAuth,
  hashPassword,
  normaliseEmail,
  noteFailure,
  oauthNext,
  PROVIDERS,
  sameOrigin,
  startSession,
  throttled,
  validEmail
} from './auth'
import { appApi, approveLink, devicesOf, findLink, LICENCE_DAYS, MAX_DEVICES, owns } from './app'
import { captureOrder, createOrder, currencyOf, money, parsePrice, refundCapture, salesOpen, sendPayout, splitSale } from './shop'
import type { IconName, Safe, Viewer } from './html'
import { count, html, icon, megabytes, page, redirect, respond, STYLE } from './html'
import { FAVICON_ICO, ICON_PNG, LOGO_PNG, TOUCH_PNG } from './icons'
import { creatorAgreement, docHash, recordAgreement, signingPublicKey } from './agree'
import type { DocId, LegalDoc } from './legal'
import { DOCS, FEE_PERCENT, HELP_ACCOUNTS, HOLD_DAYS, MIN_AGE, MIN_PAYOUT_CENTS, OPERATOR, REQUIRED, SELLER_AGE } from './legal'
import type { Graphic } from './graphics'
import { imageInfo, MAX_GRAPHIC_BYTES, MAX_GRAPHICS, safeName, useOf, zip } from './graphics'
import type { Item, Screened, Store } from './screen'
import { enqueue, runScreening, screeningOf } from './screen'

export interface Env {
  DB: D1Database
  PACKS: R2Bucket
  ADMIN_USER_IDS?: string
  MAX_PACK_MB?: string
  TWITCH_CLIENT_ID?: string
  TWITCH_CLIENT_SECRET?: string
  GOOGLE_CLIENT_ID?: string
  GOOGLE_CLIENT_SECRET?: string
  KICK_CLIENT_ID?: string
  KICK_CLIENT_SECRET?: string
  /** 'on' lets packs be sold; anything else keeps the whole library free. */
  SALES?: string
  /** Workers AI, which looks at uploaded pictures. Without it they are left to the reviewer. */
  AI?: { run(model: string, input: unknown): Promise<unknown> }
  /** The vision model asked about pictures, if not the usual one. */
  SCREEN_MODEL?: string
  /** Selling also needs PayPal credentials. */
  PAYPAL_CLIENT_ID?: string
  PAYPAL_CLIENT_SECRET?: string
  /** 'live' takes real money; anything else is PayPal's sandbox. */
  PAYPAL_ENV?: string
  /** The site's share of each sale, and tax held back from it, as percentages of the price. */
  COMMISSION_PERCENT?: string
  TAX_PERCENT?: string
  CURRENCY?: string
  /** Signs the licences purchased packs are delivered with. Its public half is built into the app. */
  LICENSE_PRIVATE_KEY?: string
  /** Where the installer is, if it is not kept in this site's own storage. */
  DOWNLOAD_URL?: string
}

/**
 * The kinds a product can be. One product is often several at once - a full
 * theme is also scenes, alerts and a transition - and is listed under each.
 */
const CATEGORIES: Record<string, string> = {
  theme: 'Full themes',
  overlay: 'Overlays',
  alerts: 'Alerts',
  transition: 'Transitions',
  scene: 'Scenes',
  emotes: 'Emotes',
  stickers: 'Stickers',
  banners: 'Banners',
  panels: 'Panels'
}

/** What goes into a stream in Hydracast, and what decorates a channel page on Twitch or Kick. */
const STREAM_KINDS = ['theme', 'overlay', 'alerts', 'transition', 'scene']
const CHANNEL_KINDS = ['emotes', 'stickers', 'banners', 'panels']

const CATEGORY_ICONS: Record<string, IconName> = {
  theme: 'sparkles',
  overlay: 'layers',
  alerts: 'bell',
  transition: 'shuffle',
  scene: 'monitor',
  emotes: 'smile',
  stickers: 'sticker',
  banners: 'image',
  panels: 'panel'
}

/** What each kind of pack is, in a line, for the category tiles. */
const CATEGORY_BLURBS: Record<string, string> = {
  theme: 'Every scene, alert and transition in one look',
  overlay: 'Frames, labels and layouts over your game',
  alerts: 'Follows, subs, raids and bits, with sound',
  transition: 'Stingers that sweep between scenes',
  scene: 'Starting soon, be right back and ending screens',
  emotes: 'For chat on Twitch and Kick, at every size',
  stickers: 'Cut-outs for panels, Discord and your overlays',
  banners: 'Profile and offline banners for your channel',
  panels: 'The About, Schedule and Rules under your stream'
}

/** The kinds a product is listed under, the first being the one it is mostly. */
const kindsOf = (pack: { category: string; categories?: string }): string[] => {
  const kinds = list(pack.categories ?? '[]').filter((k) => CATEGORIES[k])
  return kinds.length ? kinds : [pack.category]
}

/** The icon files, decoded once. */
const decode = (base64: string): Uint8Array => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))
const ICON_FILES: Record<string, { body: Uint8Array; type: string }> = {
  '/favicon.ico': { body: decode(FAVICON_ICO), type: 'image/x-icon' },
  '/logo.png': { body: decode(LOGO_PNG), type: 'image/png' },
  '/apple-touch-icon.png': { body: decode(TOUCH_PNG), type: 'image/png' },
  '/icon-192.png': { body: decode(ICON_PNG), type: 'image/png' }
}

const PAGE_SIZE = 24
const MAX_PREVIEW_BYTES = 2 * 1024 * 1024
/** A preview video: long enough for a pack to show what moves, short enough to load quickly. */
const MAX_VIDEO_BYTES = 12 * 1024 * 1024
/** How many packs one person may have waiting for review. */
const MAX_PENDING = 10
/** The kinds of file a pack may carry - the ones Hydracast will write out. */
const ASSET_TYPES = /\.(png|jpe?g|gif|webp|bmp|svg|mp4|m4v|mov|webm|mkv|ogv|mp3|wav|ogg|m4a|aac|flac|opus|txt|log|csv|json|md)$/i

interface PackRow {
  id: string
  owner_id: string
  name: string
  description: string
  category: string
  tags: string
  canvas_w: number
  canvas_h: number
  scenes: string
  hosts: string
  files: number
  has_transition: number
  bytes: number
  preview_type: string
  /** The preview video's type, or empty when the pack has none. */
  preview_video: string
  /** `withdrawn`: taken off sale by its creator, kept for those who bought it. */
  status: 'pending' | 'approved' | 'rejected' | 'withdrawn'
  /** JSON: every kind it is listed under. */
  categories: string
  /** JSON: the channel graphics it carries. */
  graphics: string
  /** 0 when it is only graphics, with no scenes to add in Hydracast. */
  has_pack: number
  price_cents: number
  reason: string
  downloads: number
  created_at: number
  owner_name: string
  owner_avatar: string
}

const PACK_COLUMNS = `packs.*, users.name AS owner_name, users.avatar AS owner_avatar
  FROM packs JOIN users ON users.id = packs.owner_id`

const graphicKey = (id: string, n: number): string => `graphics/${id}/${n}`
const graphicsOf = (pack: { graphics?: string }): Graphic[] => {
  try {
    const value = JSON.parse(pack.graphics || '[]')
    return Array.isArray(value) ? (value as Graphic[]) : []
  } catch {
    return []
  }
}
const fileKey = (id: string): string => `packs/${id}.${PACK_EXTENSION}`
const previewKey = (id: string): string => `previews/${id}`
const videoKey = (id: string): string => `previews/${id}.video`

/** Where screening finds an upload's files. */
const SCREEN_STORE: Store = {
  packKey: fileKey,
  key: (id, ref) => (ref === 'preview' ? previewKey(id) : ref === 'video' ? videoKey(id) : graphicKey(id, Number(ref.split(':')[1])))
}

/** How long screening may run after an upload, and on each turn of the timer. */
const SCREEN_MS = 20_000

/** Every word a pack shows or carries, each with what it is, for screening. */
function wordsOf(row: { name: string; description: string; tags: string }, pack: Pack | null, art: { name: string }[]): [string, string][] {
  const words: [string, string][] = [
    ['The name', row.name],
    ['The description', row.description],
    ['The tags', row.tags]
  ]
  for (const g of art) words.push(['A picture name', g.name])
  if (pack) {
    for (const asset of Object.values(pack.assets)) words.push(['A file name', asset.name])
    // Scene and source names, and whatever its text sources say.
    const said: string[] = []
    const walk = (value: unknown, key = ''): void => {
      if (typeof value === 'string') {
        if (['name', 'text', 'url'].includes(key) && value.length <= 2000) said.push(value)
      } else if (Array.isArray(value)) value.forEach((v) => walk(v, key))
      else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) walk(v, k)
    }
    walk(pack.scenes)
    words.push(['A scene, a source or its text', said.join('\n')])
  }
  return words
}

/** The files of an upload that screening goes through. */
const itemsOf = (pack: Pack | null, art: { n: number; name: string }[], hasVideo: boolean): Item[] => [
  { ref: 'preview', label: 'The preview picture' },
  ...(hasVideo ? [{ ref: 'video', label: 'The preview video' }] : []),
  ...art.map((g) => ({ ref: `graphic:${g.n}`, label: g.name })),
  ...(pack
    ? Object.entries(pack.assets)
        .filter(([, asset]) => asset.data)
        .map(([id, asset]) => ({ ref: `asset:${id}`, label: asset.name }))
    : [])
]

const list = (json: string): string[] => {
  try {
    const value = JSON.parse(json)
    return Array.isArray(value) ? value.map(String) : []
  } catch {
    return []
  }
}

const day = (ms: number): string => new Date(ms).toISOString().slice(0, 10)

/** What kind of image these bytes are, by what they are rather than what they are called. */
function imageType(bytes: Uint8Array): string | null {
  const starts = (...sig: number[]): boolean => sig.every((b, i) => bytes[i] === b)
  if (starts(0x89, 0x50, 0x4e, 0x47)) return 'image/png'
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg'
  if (starts(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return 'image/webp'
  }
  return null
}

/** What kind of video these bytes are: WebM (EBML) or MP4 (an `ftyp` box first). */
function videoType(bytes: Uint8Array): string | null {
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) return 'video/webm'
  if (String.fromCharCode(...bytes.slice(4, 8)) === 'ftyp') return 'video/mp4'
  return null
}

/** The web hosts a pack's browser sources would open. */
function hostsOf(pack: Pack): string[] {
  const hosts = new Set<string>()
  for (const scene of pack.scenes) {
    for (const source of scene.sources) {
      if (source.kind !== 'browser' || !source.url) continue
      try {
        const url = new URL(source.url)
        if (url.protocol === 'http:' || url.protocol === 'https:') hosts.add(url.host)
      } catch {
        /* not a URL; the app drops it on install */
      }
    }
  }
  return [...hosts].slice(0, 50)
}

/* ---------------------------------------------------------------- pages ---*/

/** A pack as a tile: its preview with what kind it is and what it costs on top, like a shop shelf. */
const card = (pack: PackRow): Safe => {
  const [kind, ...more] = kindsOf(pack)
  return html`
  <a class="card" href="/packs/${pack.id}">
    <div class="frame">
      <img class="shot" src="/packs/${pack.id}/preview" alt="" loading="lazy" />
      <div class="tags">
        ${pack.price_cents
          ? html`<span class="tag paid">${(pack.price_cents / 100).toFixed(2)}</span>`
          : html`<span class="tag free">Free</span>`}
        <span class="tag kind right" title="${kindsOf(pack).map((k) => CATEGORIES[k] ?? k).join(', ')}"
          >${icon(CATEGORY_ICONS[kind] ?? 'grid', 13)} ${CATEGORIES[kind] ?? kind}${more.length ? ` +${more.length}` : ''}</span
        >
      </div>
      ${pack.preview_video ? html`<span class="play" title="Has a preview video">${icon('play', 14)}</span>` : ''}
    </div>
    <div class="meta">
      <div class="name">${pack.name}</div>
      <div class="by">
        <span>by ${pack.owner_name}</span>
        <span class="stat" title="Downloads">${icon('download', 13)} ${count(pack.downloads)}</span>
      </div>
    </div>
  </a>
`
}

/** How many listed packs there are of each kind, and in all. */
async function categoryCounts(env: Env): Promise<Record<string, number>> {
  const [kinds, all] = await env.DB.batch<{ category: string; n: number }>([
    env.DB.prepare(
      `SELECT kind.value AS category, COUNT(*) AS n FROM packs, json_each(packs.categories) AS kind
       WHERE packs.status = 'approved' GROUP BY kind.value`
    ),
    env.DB.prepare("SELECT '' AS category, COUNT(*) AS n FROM packs WHERE status = 'approved'")
  ])
  const counts: Record<string, number> = {}
  for (const row of [...kinds.results, ...all.results]) counts[row.category] = row.n
  return counts
}

/** The row of kinds under the header, as on a store's front. */
const categoryBar = (active: string, counts: Record<string, number>): Safe => html`
  <div class="cats">
    <div class="inner">
      <a class="cat ${active === '' ? 'on' : ''}" href="/packs">${icon('grid', 16)} All packs <span class="n">${counts[''] ?? 0}</span></a>
      <a class="cat ${active === 'free' ? 'on' : ''}" href="/packs?price=free">${icon('gift', 16)} Free</a>
      ${[STREAM_KINDS, CHANNEL_KINDS].map(
        (group, i) => html`<span class="sep" title="${i ? 'For your channel page' : 'For your stream'}"></span>
          ${group.map(
            (id) =>
              html`<a class="cat ${active === id ? 'on' : ''}" href="/packs?category=${id}"
                >${icon(CATEGORY_ICONS[id], 16)} ${CATEGORIES[id]} ${counts[id] ? html`<span class="n">${counts[id]}</span>` : ''}</a
              >`
          )}`
      )}
    </div>
  </div>
`

async function browse(request: Request, env: Env, viewer: Viewer | null): Promise<Response> {
  const url = new URL(request.url)
  const q = (url.searchParams.get('q') ?? '').trim().slice(0, 80)
  const category = url.searchParams.get('category') ?? ''
  const sort = url.searchParams.get('sort') === 'popular' ? 'popular' : 'new'
  const price = ['free', 'paid'].includes(url.searchParams.get('price') ?? '') ? (url.searchParams.get('price') as string) : ''
  const pageNumber = Math.max(1, Number(url.searchParams.get('page')) || 1)

  const where = ["packs.status = 'approved'"]
  const args: unknown[] = []
  if (price) where.push(price === 'free' ? 'packs.price_cents = 0' : 'packs.price_cents > 0')
  if (q) {
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`
    where.push("(packs.name LIKE ? ESCAPE '\\' OR packs.description LIKE ? ESCAPE '\\' OR packs.tags LIKE ? ESCAPE '\\')")
    args.push(like, like, like)
  }
  if (CATEGORIES[category]) {
    where.push('EXISTS (SELECT 1 FROM json_each(packs.categories) WHERE json_each.value = ?)')
    args.push(category)
  }
  const { results } = await env.DB.prepare(
    `SELECT ${PACK_COLUMNS} WHERE ${where.join(' AND ')}
     ORDER BY ${sort === 'popular' ? 'packs.downloads DESC,' : ''} packs.created_at DESC
     LIMIT ? OFFSET ?`
  )
    .bind(...args, PAGE_SIZE + 1, (pageNumber - 1) * PAGE_SIZE)
    .all<PackRow>()

  const link = (change: Record<string, string>): string => {
    const params = new URLSearchParams({ q, category, price, sort, ...change })
    for (const [key, value] of [...params]) if (!value || (key === 'sort' && value === 'new')) params.delete(key)
    const query = params.toString()
    return query ? `/packs?${query}` : '/packs'
  }
  const counts = await categoryCounts(env)
  const shown = results.slice(0, PAGE_SIZE)
  const more = results.length > PAGE_SIZE
  const kind = CATEGORIES[category]
  const title = q ? `Packs matching "${q}"` : kind ? kind : price === 'free' ? 'Free packs' : 'Every pack for Hydracast'
  const blurb = q
    ? 'Searched in names, descriptions and tags.'
    : kind
      ? `${CATEGORY_BLURBS[category]}. Added to your scenes in one click.`
      : 'Overlays, alerts, transitions and whole themes for your stream, and emotes, banners and panels for your channel - made by streamers in the community.'
  const total = kind ? counts[category] ?? 0 : counts[''] ?? 0
  const body = html`
    <section class="banner">
      <h1>${title}</h1>
      <p>${blurb}</p>
      ${q || price ? '' : html`<div class="count"><b>${total}</b>${total === 1 ? 'pack' : 'packs'} listed</div>`}
    </section>
    <div class="toolbar">
      <span class="label">Price</span>
      <a class="chip ${price === '' ? 'on' : ''}" href="${link({ price: '', page: '' })}">Any</a>
      <a class="chip ${price === 'free' ? 'on' : ''}" href="${link({ price: 'free', page: '' })}">${icon('gift', 14)} Free</a>
      ${salesOpen(env) ? html`<a class="chip ${price === 'paid' ? 'on' : ''}" href="${link({ price: 'paid', page: '' })}">${icon('tag', 14)} Paid</a>` : ''}
      <span class="spacer"></span>
      <span class="label">Sort</span>
      <a class="chip ${sort === 'new' ? 'on' : ''}" href="${link({ sort: 'new', page: '' })}">${icon('clock', 14)} Newest</a>
      <a class="chip ${sort === 'popular' ? 'on' : ''}" href="${link({ sort: 'popular', page: '' })}">${icon('trending', 14)} Most downloaded</a>
    </div>
    ${shown.length
      ? html`<div class="grid">${shown.map(card)}</div>`
      : html`<div class="empty">
          ${q || category || price ? 'Nothing matches that yet.' : 'No packs have been published yet.'}
          <a href="/upload"><u>Publish the first one</u></a>.
        </div>`}
    ${pageNumber > 1 || more
      ? html`<div class="pager">
          ${pageNumber > 1 ? html`<a class="btn" href="${link({ page: String(pageNumber - 1) })}">${icon('left', 16)} ${sort === 'new' ? 'Newer' : 'Back'}</a>` : ''}
          <span>Page ${pageNumber}</span>
          ${more ? html`<a class="btn" href="${link({ page: String(pageNumber + 1) })}">${sort === 'new' ? 'Older' : 'More'} ${icon('right', 16)}</a>` : ''}
        </div>`
      : ''}
  `
  return respond(
    page(q ? 'Search' : kind ?? 'Packs', viewer, body, undefined, {
      strip: categoryBar(price === 'free' && !category ? 'free' : category in CATEGORIES ? category : '', counts)
    })
  )
}

const getPack = (env: Env, id: string): Promise<PackRow | null> =>
  env.DB.prepare(`SELECT ${PACK_COLUMNS} WHERE packs.id = ?`).bind(id).first<PackRow>()

/** A pack that is not listed is only there for its owner and for reviewers. */
const maySee = (pack: PackRow, viewer: Viewer | null): boolean =>
  pack.status === 'approved' || (!!viewer && (viewer.admin || viewer.id === pack.owner_id))

/**
 * Channel graphics by what they are for, with the sizes of one design - an
 * emote at 112, 56 and 28 - shown once, at its largest.
 */
function groupArt(art: Graphic[]): [string, { shown: Graphic; sizes: string[]; label: string }[]][] {
  // Banners of every kind, and the profile picture, are one family.
  const family = (use: string): string => (/banner|profile picture/i.test(use) ? 'Banner' : use)
  const groups = new Map<string, Map<string, Graphic[]>>()
  for (const g of art) {
    const stem = g.name.replace(/[-_ ]?\d+(x\d+)?(\.\w+)$/, '$2').toLowerCase()
    const byStem = groups.get(family(g.use)) ?? new Map<string, Graphic[]>()
    byStem.set(stem, [...(byStem.get(stem) ?? []), g])
    groups.set(family(g.use), byStem)
  }
  return [...groups].map(([name, byStem]) => [
    name,
    [...byStem.values()].map((same) => {
      const sorted = [...same].sort((a, b) => b.width * b.height - a.width * a.height)
      const shown = sorted[0]
      return {
        shown,
        sizes: sorted.map((g) => `${g.width}x${g.height}`),
        label: name === 'Banner' ? shown.use : shown.name.replace(/(-\d+)?\.\w+$/, '')
      }
    })
  ])
}

/** Whether someone may look at a product's channel graphics one by one, or take them all. */
const mayHaveArt = (pack: PackRow, viewer: Viewer | null, owned: boolean): boolean =>
  maySee(pack, viewer) && (pack.price_cents === 0 || owned || !!viewer?.admin)

async function packPage(env: Env, pack: PackRow, viewer: Viewer | null, notice?: string, bad = false): Promise<Response> {
  const scenes = list(pack.scenes)
  const hosts = list(pack.hosts)
  const kinds = kindsOf(pack)
  const art = graphicsOf(pack)
  const hasPack = pack.has_pack !== 0
  const mine = viewer?.id === pack.owner_id
  const paid = pack.price_cents > 0
  const owned = !!viewer && (await owns(env, viewer.id, pack))
  const saved = hasPack && !!viewer && !paid && !mine && (await inLibrary(env, viewer.id, pack.id))
  const showArt = mayHaveArt(pack, viewer, owned)
  const price = money(pack.price_cents, currencyOf(env))
  const artBytes = art.reduce((sum, g) => sum + g.bytes, 0)
  const inApp = html`In Hydracast, open <b>Account</b>, sign in, and press <b>Add to my scenes</b> next to it under <b>Library</b>.`
  const file = html`<a class="btn wide" href="/packs/${pack.id}/download">${icon('download', 16)} Download the scene file - ${megabytes(pack.bytes)}</a>`
  const artButton = (primary: boolean): Safe =>
    html`<a class="btn ${primary ? 'primary big' : ''} wide" href="/packs/${pack.id}/graphics"
      >${icon(primary ? 'download' : 'image', primary ? 18 : 16)} ${primary ? 'Download' : 'Channel graphics'} - ${art.length} image${art.length === 1 ? '' : 's'}, ${megabytes(artBytes)}</a
    >`
  // A free pack can be kept in an account's library, to add from inside the
  // app, or downloaded as a file. A paid one is never handed out as a file: it
  // reaches its owners through the app, which keeps it tied to their account.
  // Channel graphics are pictures for Twitch or Kick, so they are always files.
  const get = !paid
    ? pack.status !== 'approved' && !mine && !viewer?.admin
      ? html`<p class="hint">This pack is not listed.</p>`
      : !hasPack
        ? html`${artButton(true)}
            <p class="hint">A zip of every picture, at the sizes Twitch and Kick ask for. Upload them from your channel's settings.</p>`
        : mine
          ? html`<div class="owned">${icon('check', 16)} Your pack - it is in your library</div>
              <p class="hint">${inApp}</p>
              ${file} ${art.length ? artButton(false) : ''}`
          : saved
            ? html`<div class="owned">${icon('check', 16)} In your library</div>
                <p class="hint">${inApp}</p>
                ${file} ${art.length ? artButton(false) : ''}
                <form method="post" action="/packs/${pack.id}/unsave"><button class="link">Remove from your library</button></form>`
            : html`${viewer
                  ? html`<form method="post" action="/packs/${pack.id}/save">
                      <button class="primary big wide">${icon('plus', 18)} Add to library - free</button>
                    </form>`
                  : html`<a class="btn primary big wide" href="/signin?next=${encodeURIComponent(`/packs/${pack.id}`)}">${icon('plus', 18)} Add to library - free</a>`}
                ${file} ${art.length ? artButton(false) : ''}
                <p class="hint">
                  In your library it is one click away inside Hydracast. Or import the file: open
                  <b>Scenes &amp; sources</b> and press the down arrow at the top of <b>Scenes</b>.
                </p>`
    : owned
      ? html`<div class="owned">${icon('check', 16)} ${mine ? 'Your pack' : 'In your library'}</div>
          ${hasPack
            ? html`<p class="hint">${inApp} It works on up to ${MAX_DEVICES} of your PCs, and offline for ${LICENCE_DAYS} days at a time.</p>`
            : ''}
          ${art.length ? artButton(!hasPack) : ''}
          ${hasPack && (mine || viewer?.admin)
            ? html`<a class="hint" href="/packs/${pack.id}/download"><u>Download the original file</u></a>`
            : ''}`
      : pack.status !== 'approved'
        ? html`<p class="hint">This pack is no longer on sale.</p>`
        : !salesOpen(env)
          ? html`<p class="hint">${price} - sales are not open yet.</p>`
          : html`<form method="post" action="/packs/${pack.id}/buy">
                <button class="primary big wide">${icon('tag', 18)} Buy for ${price}</button>
              </form>
              <p class="hint">
                Paid once through PayPal.
                ${hasPack
                  ? `It is added to your account and used from inside Hydracast, on up to ${MAX_DEVICES} of your PCs.`
                  : 'The pictures are yours to download straight after.'}
              </p>`
  const perk = (name: IconName, title: string, text: string): Safe =>
    html`<li><span class="ic">${icon(name, 18)}</span><span><b>${title}</b>${text}</span></li>`
  const perks = [
    hasPack ? perk('zap', 'Installs in one click', 'From your library inside Hydracast - no files to unpack.') : '',
    hasPack ? perk('expand', 'Fits your canvas', `Made at ${pack.canvas_w}x${pack.canvas_h}, scaled to yours when added.`) : '',
    hasPack && pack.has_transition ? perk('shuffle', 'Brings its transition', 'It replaces the one you use when you add the pack.') : '',
    art.length ? perk('image', 'Ready for Twitch and Kick', 'Emotes, banners and panels at the sizes each platform asks for.') : '',
    perk('shield', 'Checked by the community', hosts.length ? `Looked at before listing. Opens pages from ${hosts.join(', ')}.` : 'Looked at by a person before it was listed.')
  ]
  const [creator, others] = await env.DB.batch<{ n: number; downloads: number } | PackRow>([
    env.DB.prepare("SELECT COUNT(*) AS n, COALESCE(SUM(downloads), 0) AS downloads FROM packs WHERE owner_id = ? AND status = 'approved'").bind(pack.owner_id),
    env.DB.prepare(
      `SELECT ${PACK_COLUMNS} WHERE packs.status = 'approved' AND packs.id != ?1
         AND (packs.owner_id = ?2 OR EXISTS (SELECT 1 FROM json_each(packs.categories) WHERE json_each.value = ?3))
       ORDER BY packs.owner_id = ?2 DESC, packs.downloads DESC LIMIT 4`
    ).bind(pack.id, pack.owner_id, kinds[0])
  ])
  const made = (creator.results[0] ?? { n: 0, downloads: 0 }) as { n: number; downloads: number }
  const more = others.results as PackRow[]
  // Muted so it may start by itself, and with controls so the sound can be turned on.
  const shown = pack.preview_video
    ? html`<video
        class="shot"
        src="/packs/${pack.id}/video"
        poster="/packs/${pack.id}/preview"
        autoplay
        muted
        loop
        playsinline
        controls
        preload="metadata"
        aria-label="Preview video of ${pack.name}"
      ></video>`
    : html`<img class="shot" src="/packs/${pack.id}/preview" alt="Preview of ${pack.name}" />`
  const editVideo =
    mine || viewer?.admin
      ? html`<div class="box">
          <form class="stack" method="post" action="/packs/${pack.id}/video" enctype="multipart/form-data">
            <label
              >${pack.preview_video ? 'Replace the preview video' : 'Add a preview video'}
              <span class="hint">WebM or MP4, up to ${MAX_VIDEO_BYTES / 1024 / 1024} MB. Shows what moves - alerts, transitions, animated scenes.</span>
              <input name="video" type="file" accept="video/webm,video/mp4" required />
            </label>
            <button>Upload video</button>
          </form>
          ${pack.preview_video
            ? html`<form class="gap-top" method="post" action="/packs/${pack.id}/video" enctype="multipart/form-data">
                <input type="hidden" name="remove" value="1" />
                <button class="link">Remove the video</button>
              </form>`
            : ''}
        </div>`
      : ''
  const kind = CATEGORIES[kinds[0]] ?? kinds[0]
  const useIcon = (use: string): IconName =>
    /emote|badge/i.test(use) ? 'smile' : /banner/i.test(use) ? 'image' : /panel/i.test(use) ? 'panel' : 'sticker'
  const body = html`
    <nav class="crumbs">
      <a href="/packs">Packs</a> ${icon('right', 14)}
      <a href="/packs?category=${kinds[0]}">${kind}</a> ${icon('right', 14)}
      <span>${pack.name}</span>
    </nav>
    <div class="detail">
      <div class="main-col">
        <div class="media">${shown}</div>

        <h2>What's inside</h2>
        <div class="inside">
          ${hasPack
            ? scenes.map(
                (scene) => html`<div class="piece"><span class="ic">${icon('monitor', 20)}</span><div><b>${scene}</b><small>Scene for Hydracast</small></div></div>`
              )
            : ''}
          ${hasPack && pack.has_transition
            ? html`<div class="piece"><span class="ic">${icon('shuffle', 20)}</span><div><b>Scene transition</b><small>Used between every scene</small></div></div>`
            : ''}
          ${groupArt(art).map(([use, items]) => {
            const sizes = Math.max(...items.map((i) => i.sizes.length))
            const what = use === 'Banner' ? items.map((i) => i.label.replace(/ banner$/i, '')).join(', ') : ''
            return html`<div class="piece"><span class="ic">${icon(useIcon(use), 20)}</span><div><b>${items.length} ${use}${items.length === 1 || /s$/.test(use) ? '' : 's'}</b><small>${what || (sizes > 1 ? `Each at ${sizes} sizes` : 'For your channel page')}</small></div></div>`
          })}
        </div>

        ${art.length
          ? html`<h2>For your channel page</h2>
              ${showArt
                ? groupArt(art).map(
                    ([use, items]) => html`<h3 class="group">${use}${/s$/.test(use) ? '' : 's'} <span>${items.length}</span></h3>
                      <div class="gallery ${/emote|badge/i.test(use) ? 'tight' : ''}">
                        ${items.map(
                          ({ shown: g, sizes, label }) => html`<a class="art ${g.width <= 128 && g.width === g.height ? 'small' : ''}" href="/packs/${pack.id}/graphics/${g.n}" title="${g.name}">
                            <span class="pic"><img src="/packs/${pack.id}/graphics/${g.n}" alt="${g.name}" loading="lazy" /></span>
                            <span class="cap"><b>${label}</b>${sizes.join(', ')}</span>
                          </a>`
                        )}
                      </div>`
                  )
                : html`<p class="hint">The ${art.length} pictures are shown here once the pack is yours.</p>`}`
          : ''}

        <h2>About this pack</h2>
        <p class="desc">${pack.description || 'The creator has not written a description.'}</p>
        ${pack.tags
          ? html`<div class="toolbar gap-top">
              ${pack.tags
                .split(',')
                .map((t) => t.trim())
                .filter(Boolean)
                .map((t) => html`<a class="chip" href="/packs?q=${encodeURIComponent(t)}">${icon('tag', 13)} ${t}</a>`)}
            </div>`
          : ''}
      </div>

      <aside class="side">
        <div class="buy">
          <div class="tags">
            ${paid ? html`<span class="tag paid">${price}</span>` : html`<span class="tag free">Free</span>`}
            ${kinds.map((k) => html`<a class="tag kind" href="/packs?category=${k}">${icon(CATEGORY_ICONS[k] ?? 'grid', 13)} ${CATEGORIES[k] ?? k}</a>`)}
            ${pack.preview_video ? html`<span class="tag kind">${icon('play', 12)} Video</span>` : ''}
            ${pack.status !== 'approved' ? html`<span class="status ${pack.status}">${pack.status}</span>` : ''}
          </div>
          <h1>${pack.name}</h1>
          <a class="creator" href="/u/${pack.owner_id}">
            ${pack.owner_avatar ? html`<img class="avatar" src="${pack.owner_avatar}" alt="" />` : html`<span class="initial">${pack.owner_name.slice(0, 1).toUpperCase()}</span>`}
            <span>
              by <b>${pack.owner_name}</b>
              <small>Community creator - ${made.n} pack${made.n === 1 ? '' : 's'}, ${count(made.downloads)} download${made.downloads === 1 ? '' : 's'}</small>
            </span>
          </a>
          ${pack.status === 'rejected' && pack.reason ? html`<p class="hint">Reviewer's note: ${pack.reason}</p>` : ''}
          <div class="actions">${get}</div>
          <ul class="perks">${perks}</ul>
        </div>
        <div class="stats">
          <div><b>${count(pack.downloads)}</b><span>Downloads</span></div>
          ${hasPack
            ? html`<div><b>${scenes.length}</b><span>Scene${scenes.length === 1 ? '' : 's'}</span></div>`
            : html`<div><b>${art.length}</b><span>Image${art.length === 1 ? '' : 's'}</span></div>`}
          <div><b>${megabytes(pack.bytes + (hasPack ? artBytes : 0))}</b><span>Size</span></div>
        </div>
        <div class="box">
          <dl class="facts">
            ${hasPack ? html`<dt>Made for</dt><dd>${pack.canvas_w}x${pack.canvas_h}</dd>` : ''}
            ${hosts.length ? html`<dt>Opens pages from</dt><dd>${hosts.join(', ')}</dd>` : ''}
            <dt>Published</dt>
            <dd>${day(pack.created_at)}</dd>
          </dl>
          ${pack.status === 'approved' && !mine ? html`<p class="hint gap-top"><a href="/packs/${pack.id}/report"><u>Report this pack</u></a> if it breaks the <a href="/guidelines"><u>Community Guidelines</u></a>.</p>` : ''}
        </div>
        ${editVideo}
        ${mine || viewer?.admin
          ? html`<div class="box">
              <form method="post" action="/packs/${pack.id}/delete">
                <button class="danger">${paid ? 'Take off sale' : 'Delete this pack'}</button>
              </form>
            </div>`
          : ''}
      </aside>
    </div>

    ${more.length
      ? html`<div class="shelf">
            <h2>${icon('sparkles', 20)} ${more.some((p) => p.owner_id === pack.owner_id) ? `More from ${pack.owner_name}` : `More ${kind.toLowerCase()}`}</h2>
            <a class="more" href="/packs?category=${kinds[0]}">See all ${icon('arrow', 14)}</a>
          </div>
          <div class="grid">${more.map(card)}</div>`
      : ''}
  `
  return respond(
    page(pack.name, viewer, body, notice ? { text: notice, bad } : undefined, {
      description: `${pack.name} - ${paid ? price : 'free'} ${kinds.map((k) => (CATEGORIES[k] ?? k).toLowerCase()).join(', ')} by ${pack.owner_name}, from the Hydracast community. ${pack.description}`.slice(0, 300)
    }),
    bad ? 400 : 200
  )
}

/** Every channel graphic of a product as one zip, or one of them as itself. */
async function packGraphics(env: Env, viewer: Viewer | null, id: string, which: string | undefined, ctx: ExecutionContext): Promise<Response> {
  const pack = await getPack(env, id)
  if (!pack) return notFound(viewer)
  const owned = !!viewer && (await owns(env, viewer.id, pack))
  if (!mayHaveArt(pack, viewer, owned)) return notFound(viewer)
  const art = graphicsOf(pack)
  if (which !== undefined) {
    const g = art.find((item) => String(item.n) === which)
    const object = g ? await env.PACKS.get(graphicKey(id, g.n)) : null
    if (!g || !object) return notFound(viewer)
    return new Response(object.body, {
      headers: {
        'content-type': g.type,
        'content-length': String(object.size),
        'x-content-type-options': 'nosniff',
        'content-security-policy': "default-src 'none'",
        'cache-control': pack.price_cents ? 'private, max-age=3600' : 'public, max-age=86400'
      }
    })
  }
  if (!art.length) return notFound(viewer)
  const files: { name: string; data: Uint8Array }[] = []
  const used = new Set<string>()
  for (const g of art) {
    const object = await env.PACKS.get(graphicKey(id, g.n))
    if (!object) continue
    // Sorted into a folder for what each is for, and never two of one name.
    let name = `${safeName(g.use, 'Other')}/${safeName(g.name, `image-${g.n}`)}`
    if (used.has(name.toLowerCase())) name = name.replace(/(\.\w+)?$/, `-${g.n}$1`)
    used.add(name.toLowerCase())
    files.push({ name, data: new Uint8Array(await object.arrayBuffer()) })
  }
  // A product that is only pictures is counted when they are taken; one with
  // scenes is counted by its scene file.
  if (pack.status === 'approved' && !pack.has_pack) {
    ctx.waitUntil(env.DB.prepare('UPDATE packs SET downloads = downloads + 1 WHERE id = ?').bind(id).run())
  }
  const archive = safeName(pack.name, 'graphics').replace(/\s+/g, '-')
  return new Response(zip(files), {
    headers: {
      'content-type': 'application/zip',
      'content-disposition': `attachment; filename="${archive}-channel-graphics.zip"`,
      'cache-control': 'no-store'
    }
  })
}


/** Whether a free pack has been added to an account's library from the site. */
async function inLibrary(env: Env, userId: string, packId: string): Promise<boolean> {
  return !!(await env.DB.prepare('SELECT 1 FROM saved_packs WHERE user_id = ? AND pack_id = ?').bind(userId, packId).first())
}

/** Puts a free, listed pack in the viewer's library, or takes it out. */
async function saveToLibrary(env: Env, viewer: Viewer, id: string, keep: boolean): Promise<Response> {
  const pack = await getPack(env, id)
  if (!pack || pack.status !== 'approved') return notFound(viewer)
  // Only scenes go in the library; pictures for a channel page are downloaded.
  if (pack.price_cents || !pack.has_pack) return redirect(`/packs/${id}`)
  if (keep) {
    await env.DB.prepare('INSERT OR IGNORE INTO saved_packs (user_id, pack_id, added_at) VALUES (?, ?, ?)')
      .bind(viewer.id, id, Date.now())
      .run()
    return packPage(env, pack, viewer, `${pack.name} is in your library. Open Hydracast and add it from Account - Library.`)
  }
  await env.DB.prepare('DELETE FROM saved_packs WHERE user_id = ? AND pack_id = ?').bind(viewer.id, id).run()
  return packPage(env, pack, viewer, `${pack.name} was taken out of your library. Scenes you already made from it stay.`)
}

async function profile(env: Env, viewer: Viewer | null, id: string): Promise<Response> {
  const user = await env.DB.prepare('SELECT id, name, avatar, created_at FROM users WHERE id = ?')
    .bind(id)
    .first<{ id: string; name: string; avatar: string; created_at: number }>()
  if (!user) return notFound(viewer)
  const { results } = await env.DB.prepare(
    `SELECT ${PACK_COLUMNS} WHERE packs.owner_id = ? AND packs.status = 'approved' ORDER BY packs.created_at DESC LIMIT 100`
  )
    .bind(id)
    .all<PackRow>()
  const downloads = results.reduce((sum, p) => sum + p.downloads, 0)
  const body = html`
    <div class="profile">
      ${user.avatar ? html`<img class="avatar" src="${user.avatar}" alt="" />` : html`<span class="initial">${user.name.slice(0, 1).toUpperCase()}</span>`}
      <div>
        <h1>${user.name}</h1>
        <p class="sub">
          Creator since ${day(user.created_at)} - ${results.length} pack${results.length === 1 ? '' : 's'} -
          ${count(downloads)} download${downloads === 1 ? '' : 's'}
        </p>
      </div>
    </div>
    ${results.length
      ? html`<div class="grid">${results.map(card)}</div>`
      : html`<div class="empty">Nothing published yet.</div>`}
  `
  return respond(page(user.name, viewer, body))
}

/* ---------------------------------------------------------------- legal ---*/

/** The two boxes ticked to accept the terms: what is agreed to, and that the person is old enough. */
const agreeBoxes = (): Safe => html`
  <label class="check"
    ><input type="checkbox" name="agree" value="yes" required />
    <span>
      I have read and agree to the <a href="/terms" target="_blank" rel="noopener">Terms of Service</a>, the
      <a href="/guidelines" target="_blank" rel="noopener">Community Guidelines</a> and the
      <a href="/privacy" target="_blank" rel="noopener">Privacy Policy</a>.
    </span></label
  >
  <label class="check"
    ><input type="checkbox" name="age" value="yes" required />
    <span>I am at least ${MIN_AGE}, and old enough where I live to accept them - or a parent or guardian has agreed for me.</span></label
  >
`

const legalNav = (active: string): Safe => html`
  <nav>
    ${Object.values(DOCS).map((d) => html`<a class="${d.path === active ? 'on' : ''}" href="${d.path}">${d.title}</a>`)}
    <a class="${active === '/help/accounts' ? 'on' : ''}" href="/help/accounts">How accounts work</a>
    <a class="${active === '/legal' ? 'on' : ''}" href="/legal">Checking a record</a>
  </nav>
`

function legalPage(viewer: Viewer | null, doc: LegalDoc): Response {
  const body = html`
    <div class="legal">
      ${legalNav(doc.path)}
      <article>
        <h1>${doc.title}</h1>
        <p class="meta">Version ${doc.version} - in effect from ${doc.version}. ${doc.summary}</p>
        ${doc.body}
      </article>
    </div>
  `
  return respond(page(doc.title, viewer, body, undefined, { description: doc.summary }))
}

function helpPage(viewer: Viewer | null): Response {
  const body = html`
    <div class="legal">
      ${legalNav('/help/accounts')}
      <article>
        <h1>How accounts and connections work</h1>
        ${HELP_ACCOUNTS}
      </article>
    </div>
  `
  return respond(page('How accounts work', viewer, body))
}

async function legalIndex(env: Env, viewer: Viewer | null): Promise<Response> {
  const key = await signingPublicKey(env)
  const body = html`
    <div class="legal">
      ${legalNav('/legal')}
      <article>
        <h1>Checking an agreement record</h1>
        <p>
          When you accept a document, Hydracast writes down what you accepted - the document, its version, a SHA-256
          fingerprint of its exact text, the time, and where the acceptance came from - and signs that record with the
          site's Ed25519 key. Your records are listed on your <a href="/account"><u>account page</u></a>, each with the
          exact signed text and its signature.
        </p>
        <p>
          Anyone can check a record with the public key below and any Ed25519 tool: the signature must verify against
          the record's text exactly as shown, character for character. Change a single character and it no longer
          verifies. The same key signs the licences of bought packs.
        </p>
        <h2>The site's public key (Ed25519, base64url)</h2>
        <pre class="record">${key || 'Not configured on this copy of the site.'}</pre>
        <h2>The documents and their fingerprints</h2>
        <div class="docs">
          ${await Promise.all(
            Object.values(DOCS).map(
              async (d) => html`<a href="${d.path}"><span><b>${d.title}</b><span class="hint">Version ${d.version} - SHA-256 ${await docHash(d.id)}</span></span></a>`
            )
          )}
        </div>
      </article>
    </div>
  `
  return respond(page('Agreement records', viewer, body))
}

/** Asked of anyone signed in who has not accepted the current documents - new accounts, and everyone after a change. */
async function agreePage(env: Env, viewer: Viewer, next: string, error = ''): Promise<Response> {
  const { results } = await env.DB.prepare('SELECT DISTINCT document FROM agreements WHERE user_id = ?').bind(viewer.id).all<{ document: string }>()
  const before = new Set(results.map((r) => r.document))
  const body = html`
    <section class="banner">
      <h1>${before.size ? 'Our terms have changed' : 'One step before you start'}</h1>
      <p>
        ${before.size
          ? 'Please read and accept the new versions to keep using your account.'
          : 'Hydracast is made by the community, for the community. To keep it safe for everyone - streamers of every age use it - please read and accept these.'}
      </p>
    </section>
    <div class="split">
      <div>
        <div class="docs">
          ${REQUIRED.map((id) => {
            const d = DOCS[id]
            return html`<a href="${d.path}" target="_blank" rel="noopener"
              >${icon(id === 'privacy' ? 'shield' : id === 'guidelines' ? 'users' : 'library', 20)}
              <span><b>${d.title}</b><span class="hint">${d.summary}</span></span>
              ${before.has(id) ? html`<span class="tag kind new">Updated</span>` : ''}</a
            >`
          })}
          <a href="/help/accounts" target="_blank" rel="noopener"
            >${icon('key', 20)}<span><b>How accounts and connections work</b><span class="hint">What signing in, the app and Twitch or Kick connections can see and do.</span></span></a
          >
        </div>
        <p class="hint">
          In short: no sexual or suggestive content anywhere, only share work that is yours, and packs are for your
          own streams. ${salesOpen(env) ? `Sellers get the price minus Hydracast's ${FEE_PERCENT}% platform fee and PayPal's fee.` : 'Every pack is free for now - selling is not open.'}
        </p>
      </div>
      <form class="stack box" method="post" action="/agree">
        <input type="hidden" name="next" value="${next}" />
        ${agreeBoxes()}
        <button class="primary big">${icon('check', 18)} I agree</button>
        <span class="hint">
          Pressing <b>I agree</b> is your electronic signature. A signed record of it is kept and shown on your account page.
        </span>
      </form>
    </div>
    <form class="gap-top" method="post" action="/signout"><button class="link">Not now - sign out</button></form>
  `
  return respond(page('Accept the terms', viewer, body, error ? { text: error, bad: true } : undefined), error ? 400 : 200)
}

async function agree(request: Request, env: Env, viewer: Viewer): Promise<Response> {
  const form = await request.formData()
  const next = safeNext(String(form.get('next') ?? '/'))
  if (form.get('agree') !== 'yes' || form.get('age') !== 'yes') {
    return agreePage(env, viewer, next, 'Tick both boxes to continue.')
  }
  await recordAgreement(request, env, viewer.id, REQUIRED, 'web')
  return redirect(next === '/agree' ? '/' : next)
}

/** One agreement record, as signed - its owner's to see. */
async function receiptPage(env: Env, viewer: Viewer, id: string): Promise<Response> {
  const row = await env.DB.prepare('SELECT * FROM agreements WHERE id = ? AND user_id = ?')
    .bind(id, viewer.id)
    .first<{ document: string; version: string; accepted_at: number; statement: string; signature: string; text_sha256: string }>()
  if (!row) return notFound(viewer)
  const doc = DOCS[row.document as DocId]
  const body = html`
    <div class="legal">
      ${legalNav('')}
      <article>
        <h1>${doc?.title ?? row.document} - your acceptance</h1>
        <p class="meta">Version ${row.version}, accepted ${new Date(row.accepted_at).toUTCString()}.</p>
        <h2>The record, exactly as signed</h2>
        <pre class="record">${row.statement}</pre>
        <h2>Signature (Ed25519, base64)</h2>
        <pre class="record">${row.signature || 'This copy of the site has no signing key.'}</pre>
        <h2>Public key (base64url)</h2>
        <pre class="record">${await signingPublicKey(env)}</pre>
        <p>
          The fingerprint ${row.text_sha256} is the SHA-256 of the document's text as it was shown.
          ${doc && doc.version === row.version ? html`It is still the current version: <a href="${doc.path}"><u>read it</u></a>.` : 'A newer version has replaced it.'}
          <a href="/legal"><u>How to check a record</u></a>.
        </p>
      </article>
    </div>
  `
  return respond(page('Agreement record', viewer, body))
}

function signInPage(env: Env, viewer: Viewer | null, error = '', next = '/'): Response {
  const providers = enabledProviders(env)
  const body = html`
    <h1>Sign in</h1>
    <p class="sub">
      One account both downloads and publishes. Use whichever of these you like. New accounts are asked to accept
      the <a href="/terms"><u>Terms of Service</u></a>, <a href="/guidelines"><u>Community Guidelines</u></a> and
      <a href="/privacy"><u>Privacy Policy</u></a> first. <a href="/help/accounts"><u>How sign-in works</u></a>.
    </p>
    ${providers.length
      ? html`<div class="providers">
          ${providers.map(
            (name) =>
              html`<a class="btn" href="/auth/${name}?next=${encodeURIComponent(next)}"
                >Continue with ${PROVIDERS[name].label}</a
              >`
          )}
        </div>`
      : ''}
    <div class="split">
      <form class="stack box" method="post" action="/signin">
        <h2 class="flush">With an email and password</h2>
        <input type="hidden" name="next" value="${next}" />
        <label>Email <input name="email" type="email" required autocomplete="email" /></label>
        <label>Password <input name="password" type="password" required autocomplete="current-password" /></label>
        <button class="primary">Sign in</button>
      </form>
      <form class="stack box" method="post" action="/signup">
        <h2 class="flush">New here? Make an account</h2>
        <input type="hidden" name="next" value="${next}" />
        <label>Name shown on your packs <input name="name" required maxlength="40" autocomplete="nickname" /></label>
        <label>Email <input name="email" type="email" required autocomplete="email" /></label>
        <label
          >Password <span class="hint">At least 10 characters.</span>
          <input name="password" type="password" required minlength="10" autocomplete="new-password" />
        </label>
        ${agreeBoxes()}
        <button class="primary">Create account</button>
        <span class="hint">
          There is no password reset by email yet - attach a Twitch, Google or Kick sign-in on your
          account page so you always have a way back in.
        </span>
      </form>
    </div>
  `
  return respond(page('Sign in', viewer, body, error ? { text: error, bad: true } : undefined), error ? 400 : 200)
}

async function uploadPage(env: Env, viewer: Viewer, error = ''): Promise<Response> {
  const seller = await env.DB.prepare('SELECT paypal_email FROM users WHERE id = ?').bind(viewer.id).first<{ paypal_email: string }>()
  const creator = await creatorAgreement(env, viewer.id)
  const canSell = salesOpen(env) && !!seller?.paypal_email && creator?.age === 'adult'
  const body = html`
    <section class="banner">
      <h1>Share with the community</h1>
      <p>
        Everything here is made by streamers for streamers. Publish scenes for Hydracast, pictures for
        a Twitch or Kick channel page, or both together as one pack.
      </p>
    </section>
    <form class="stack" method="post" action="/upload" enctype="multipart/form-data">
      <label
        >Scene pack
        <span class="hint">
          A .${PACK_EXTENSION} file, up to ${maxPackMb(env)} MB. Export it from Hydracast: <b>Scenes &amp; sources</b>,
          then the up arrow at the top of <b>Scenes</b>. Its name and description come from the file. Leave it
          out if you are only sharing pictures.
        </span>
        <input name="pack" type="file" accept=".${PACK_EXTENSION}" />
      </label>
      <label
        >Channel graphics
        <span class="hint">
          Optional. Emotes, stickers, banners, panels - PNG, JPEG, GIF or WebP, up to ${MAX_GRAPHICS} of them,
          ${MAX_GRAPHIC_BYTES / 1024 / 1024} MB each. Each is labelled by its size: 112x112 is an emote, 1200x480 a
          Twitch banner, 1280x700 a Kick banner, 320 wide a panel.
        </span>
        <input name="graphics" type="file" accept="image/png,image/jpeg,image/gif,image/webp" multiple />
      </label>
      <label
        >Name <span class="hint">Only needed without a scene pack, which names itself.</span>
        <input name="name" maxlength="80" placeholder="Neon emotes" />
      </label>
      <label
        >Description <span class="hint">Only needed without a scene pack.</span>
        <textarea name="description" rows="3" maxlength="1000"></textarea>
      </label>
      <label
        >Preview image <span class="hint">A screenshot of it in use. PNG, JPEG or WebP, up to 2 MB, 16:9 looks best.</span>
        <input name="preview" type="file" accept="image/png,image/jpeg,image/webp" required />
      </label>
      <label
        >Preview video
        <span class="hint">Optional. A short clip of it moving - alerts going off, a transition, an animated scene. WebM or MP4, up to ${MAX_VIDEO_BYTES / 1024 / 1024} MB.</span>
        <input name="video" type="file" accept="video/webm,video/mp4" />
      </label>
      <fieldset>
        <legend>What is it? Tick every kind it is - a full theme is usually scenes, alerts and a transition too.</legend>
        <div class="kindpick">
          ${Object.entries(CATEGORIES).map(
            ([id, label]) => html`<label><input type="checkbox" name="category" value="${id}" /> ${icon(CATEGORY_ICONS[id], 16)} ${label}</label>`
          )}
        </div>
      </fieldset>
      <label
        >Tags <span class="hint">Optional. A few words people might search for, separated by commas.</span>
        <input name="tags" maxlength="120" placeholder="neon, minimal, fps" />
      </label>
      ${canSell
        ? html`<label
            >Price in ${currencyOf(env)}
            <span class="hint">
              Leave empty for a free pack. Otherwise 1.00 to 500.00. Buyers pay exactly this. Hydracast keeps
              ${FEE_PERCENT}% of it, PayPal's fee for the payment comes off too, and you get the rest - on a 10.00 sale,
              about 8.16. Sales are paid out after ${HOLD_DAYS} days. <a href="/creator-terms"><u>Details</u></a>.
            </span>
            <input name="price" inputmode="decimal" placeholder="Free" maxlength="8" />
          </label>`
        : html`<span class="hint">
            This pack will be free.
            ${salesOpen(env)
              ? html`To sell packs, <a href="/account"><u>add your PayPal address</u></a> first.`
              : 'Selling is not open yet.'}
          </span>`}
      <div class="box stack">
        ${creator
          ? ''
          : html`<label class="check"
                ><input type="checkbox" name="creator" value="yes" required />
                <span>I have read and agree to the <a href="/creator-terms" target="_blank" rel="noopener">Creator and Seller Terms</a>, including the ${FEE_PERCENT}% platform fee on sales.</span></label
              >
              <label class="check"><input type="radio" name="creatorAge" value="adult" required /> <span>I am ${SELLER_AGE} or older.</span></label>
              <label class="check"
                ><input type="radio" name="creatorAge" value="guardian" />
                <span>I am under ${SELLER_AGE} and my parent or guardian allows me to publish free packs.</span></label
              >`}
        <label class="check"
          ><input type="checkbox" name="rules" value="yes" required />
          <span>
            This follows the <a href="/guidelines" target="_blank" rel="noopener">Community Guidelines</a> - nothing
            sexual or suggestive, nothing harmful - and everything in it is mine to share.
          </span></label
        >
      </div>
      <button class="primary">Send for review</button>
      <span class="hint">
        Someone from the community looks at every pack before it is listed. Breaking the rules gets a pack removed
        and can close the account.
      </span>
    </form>
  `
  return respond(page('Publish', viewer, body, error ? { text: error, bad: true } : undefined), error ? 400 : 200)
}

async function accountPage(env: Env, viewer: Viewer, notice = '', bad = false): Promise<Response> {
  const { results: packs } = await env.DB.prepare(
    `SELECT ${PACK_COLUMNS} WHERE packs.owner_id = ? ORDER BY packs.created_at DESC`
  )
    .bind(viewer.id)
    .all<PackRow>()
  const { results: identities } = await env.DB.prepare('SELECT provider FROM identities WHERE user_id = ?')
    .bind(viewer.id)
    .all<{ provider: ProviderName }>()
  const account = await env.DB.prepare('SELECT email, paypal_email FROM users WHERE id = ?')
    .bind(viewer.id)
    .first<{ email: string | null; paypal_email: string }>()
  const devices = await devicesOf(env, viewer.id)
  const earnings = await sellerBalance(env, viewer.id)
  const { results: agreements } = await env.DB.prepare(
    `SELECT id, document, version, accepted_at, via, subject FROM agreements WHERE user_id = ? ORDER BY accepted_at DESC LIMIT 40`
  )
    .bind(viewer.id)
    .all<{ id: string; document: string; version: string; accepted_at: number; via: string; subject: string }>()
  const isCreator = await creatorAgreement(env, viewer.id)
  const currency = currencyOf(env)
  const attached = new Set(identities.map((i) => i.provider))
  const offered = enabledProviders(env).filter((name) => !attached.has(name))

  const body = html`
    <h1>Your account</h1>
    <p class="sub">Your user id is <code>${viewer.id}</code></p>
    <div class="split">
      <form class="stack box" method="post" action="/account">
        <label>Name shown on your packs <input name="name" value="${viewer.name}" required maxlength="40" /></label>
        <button>Save name</button>
      </form>
      <div class="box">
        <b>Ways you sign in</b>
        <p class="hint">
          ${[...(account?.email ? [`Email (${account.email})`] : []), ...[...attached].map((p) => PROVIDERS[p].label)].join(
            ', '
          )}
        </p>
        ${offered.map((name) => html`<a class="btn" href="/auth/${name}?next=/account">Attach ${PROVIDERS[name].label}</a> `)}
        <form class="gap-top" method="post" action="/signout"><button>Sign out</button></form>
      </div>
    </div>
    <div class="split">
      ${salesOpen(env) || earnings.sales || earnings.sent
        ? html`<form class="stack box" method="post" action="/account/paypal">
        <b>Getting paid</b>
        <label
          >PayPal address your earnings are sent to
          <input name="paypal" type="email" value="${account?.paypal_email ?? ''}" placeholder="you@example.com" />
        </label>
        <span class="hint">
          ${earnings.sales} sale${earnings.sales === 1 ? '' : 's'} - ${money(earnings.available, currency)} ready to pay out,
          ${money(earnings.held, currency)} still in the ${HOLD_DAYS}-day hold, ${money(earnings.sent, currency)} paid so far.
          From each sale Hydracast keeps ${FEE_PERCENT}% and PayPal's fee comes off; payouts go out once at least
          ${money(MIN_PAYOUT_CENTS, currency)} is ready. <a href="/creator-terms"><u>How payouts work</u></a>.
        </span>
        ${isCreator?.age === 'adult'
          ? ''
          : html`<label class="check"
              ><input type="checkbox" name="adult" value="yes" />
              <span>I am ${SELLER_AGE} or older, this PayPal account is mine, and I agree to the <a href="/creator-terms" target="_blank" rel="noopener">Creator and Seller Terms</a>, including the ${FEE_PERCENT}% platform fee.</span></label
            >`}
        <button>Save PayPal address</button>
        <a class="hint" href="/orders"><u>See every sale and purchase</u></a>
      </form>`
        : html`<div class="box">
            <b>Everything here is free</b>
            <p class="hint">Selling is not open, so no pack can be priced and nobody is charged. Whatever you publish is shared free with the community.</p>
          </div>`}
      <div class="box">
        <b>PCs signed in to this account</b>
        <p class="hint">Purchased packs work on up to ${MAX_DEVICES} PCs. Sign one out to free its place.</p>
        ${devices.length
          ? devices.map(
              (device) => html`<form class="device" method="post" action="/account/devices">
                <input type="hidden" name="device" value="${device.device_id}" />
                <span class="grow">${device.device_name} <span class="hint">- last seen ${day(device.last_seen)}</span></span>
                <button class="danger">Sign out</button>
              </form>`
            )
          : html`<p class="hint">None yet. In Hydracast, open <b>Account</b> and press <b>Sign in</b>.</p>`}
      </div>
    </div>
    <h2>Your agreements</h2>
    <div class="box">
      ${agreements.length
        ? html`<table class="money">
            <tr><th>Document</th><th>Version</th><th>Accepted</th><th>How</th><th></th></tr>
            ${agreements.map(
              (a) => html`<tr>
                <td>${DOCS[a.document as DocId]?.title ?? a.document}${a.subject ? html` <span class="hint">for <a href="/packs/${a.subject}"><u>a pack</u></a></span>` : ''}</td>
                <td>${a.version}</td>
                <td>${new Date(a.accepted_at).toISOString().slice(0, 16).replace('T', ' ')} UTC</td>
                <td>${a.via === 'signup' ? 'Signing up' : a.via === 'upload' ? 'Publishing' : a.via === 'payouts' ? 'Getting paid' : 'On the site'}</td>
                <td class="n"><a href="/account/agreements/${a.id}"><u>Signed record</u></a></td>
              </tr>`
            )}
          </table>`
        : html`<p class="hint">None yet.</p>`}
      <p class="hint">Each record is signed by the site, so it can be checked later. <a href="/legal"><u>How</u></a>.</p>
    </div>
    <h2>Your packs</h2>
    ${packs.length
      ? html`<div class="rows">
          ${packs.map(
            (pack) => html`<div class="row">
              <img class="thumb" src="/packs/${pack.id}/preview" alt="" />
              <div class="grow">
                <a href="/packs/${pack.id}"><b>${pack.name}</b></a>
                <span class="status ${pack.status}">${pack.status === 'pending' ? 'waiting for review' : pack.status}</span>
                <div class="hint">
                  ${pack.price_cents ? money(pack.price_cents, currency) : 'Free'} - ${day(pack.created_at)} -
                  ${megabytes(pack.bytes)} - ${pack.downloads} downloads
                  ${pack.status === 'rejected' && pack.reason ? ` - ${pack.reason}` : ''}
                </div>
              </div>
              <form method="post" action="/packs/${pack.id}/delete">
                <button class="danger">${pack.price_cents ? 'Take off sale' : 'Delete'}</button>
              </form>
            </div>`
          )}
        </div>`
      : html`<div class="empty">You have not published anything yet. <a href="/upload"><u>Publish a pack</u></a>.</div>`}
  `
  return respond(page('Account', viewer, body, notice ? { text: notice, bad } : undefined))
}

const FLAG_KINDS: Record<string, string> = { copy: 'Copied file', brand: 'Another store', sexual: 'Sexual content' }

/** What screening found in a pack, as the reviewer reads it. */
function screeningNote(found: Screened | undefined): Safe {
  if (!found || !found.seen) return html`<div class="screen"><span class="status pending">Not screened yet</span></div>`
  return html`<div class="screen">
    ${found.flagged.length
      ? html`<ul class="flags">
          ${found.flagged.slice(0, 12).map(
            (f) =>
              html`<li>
                <span class="status rejected">${FLAG_KINDS[f.kind] ?? f.kind}</span> ${f.detail}${f.pack
                  ? html` - <a href="/packs/${f.pack}"><u>see it</u></a>`
                  : ''}
              </li>`
          )}
          ${found.flagged.length > 12 ? html`<li>and ${found.flagged.length - 12} more.</li>` : ''}
        </ul>`
      : found.waiting
        ? ''
        : html`<span class="status approved">Screening found nothing</span>`}
    ${found.waiting ? html`<span class="status pending">Still screening ${found.waiting} file${found.waiting === 1 ? '' : 's'}</span>` : ''}
    ${found.unchecked.length
      ? html`<details class="hint">
          <summary>${found.unchecked.length} not looked at automatically - look yourself</summary>
          ${found.unchecked.slice(0, 40).join('; ')}
        </details>`
      : ''}
  </div>`
}

async function adminPage(env: Env, viewer: Viewer, notice = ''): Promise<Response> {
  const { results } = await env.DB.prepare(
    `SELECT ${PACK_COLUMNS} WHERE packs.status = 'pending' ORDER BY packs.created_at ASC LIMIT 100`
  ).all<PackRow>()
  const screened = await screeningOf(env, results.map((pack) => pack.id))
  const body = html`
    <h1>Waiting for review</h1>
    <p class="sub">
      Oldest first. Download a pack and install it in Hydracast to see it before approving - a pack
      can only use the files inside it, but those files are whatever its creator put there. Every upload is
      screened first for copied files, other stores' names and sexual content, and what that found is under each
      pack. It is a pointer, not a verdict - a clean result does not replace looking.
    </p>
    ${results.length
      ? html`<div class="rows">
          ${results.map(
            (pack) => html`<div class="row">
              <img class="thumb" src="/packs/${pack.id}/preview" alt="" />
              <div class="grow">
                <a href="/packs/${pack.id}"><b>${pack.name}</b></a> by ${pack.owner_name}
                <div class="hint">
                  ${pack.price_cents ? money(pack.price_cents, currencyOf(env)) : 'Free'} -
                  ${kindsOf(pack).map((k) => CATEGORIES[k] ?? k).join(', ')} - ${megabytes(pack.bytes)}
                  ${pack.has_pack ? ` - ${pack.files} file(s) - scenes: ${list(pack.scenes).join(', ')}` : ''}
                  ${graphicsOf(pack).length ? ` - ${graphicsOf(pack).length} channel graphic(s)` : ''}
                  ${list(pack.hosts).length ? ` - opens pages from: ${list(pack.hosts).join(', ')}` : ''}
                </div>
                ${pack.has_pack ? html`<a class="hint" href="/packs/${pack.id}/download"><u>Download to inspect</u></a> ` : ''}
                ${graphicsOf(pack).length ? html`<a class="hint" href="/packs/${pack.id}/graphics"><u>Download the pictures</u></a>` : ''}
                ${screeningNote(screened.get(pack.id))}
              </div>
              <form method="post" action="/admin/packs/${pack.id}">
                <input name="reason" placeholder="Reason, if rejecting" maxlength="200" />
                <button name="decision" value="approved" class="primary">${screened.get(pack.id)?.flagged.length ? 'Approve anyway' : 'Approve'}</button>
                <button name="decision" value="rejected" class="danger">Reject</button>
              </form>
            </div>`
          )}
        </div>`
      : html`<div class="empty">Nothing is waiting.</div>`}
    ${await reportsSection(env)}
    ${await payoutsSection(env)}
  `
  return respond(page('Review', viewer, body, notice ? { text: notice } : undefined))
}

const notFound = (viewer: Viewer | null): Response =>
  respond(page('Not found', viewer, html`<div class="empty">There is nothing at this address.</div>`), 404)

const forbidden = (viewer: Viewer | null): Response =>
  respond(page('Not allowed', viewer, html`<div class="empty">This page is not yours to open.</div>`), 403)

/* -------------------------------------------------------------- actions ---*/

const maxPackMb = (env: Env): number => Math.min(90, Math.max(1, Number(env.MAX_PACK_MB) || 25))

/** Only ever back to a page of our own. */
const safeNext = (next: string | null): string => (next && /^\/(?!\/)[\w\-/?=&.%]*$/.test(next) ? next : '/')

async function createUser(env: Env, name: string, avatar: string, email: string | null, password: string | null): Promise<string> {
  const id = crypto.randomUUID()
  await env.DB.prepare('INSERT INTO users (id, name, avatar, email, password, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, cleanName(name), avatar, email, password, Date.now())
    .run()
  return id
}

async function signUp(request: Request, env: Env): Promise<Response> {
  const form = await request.formData()
  const next = safeNext(String(form.get('next') ?? ''))
  const email = normaliseEmail(String(form.get('email') ?? ''))
  const password = String(form.get('password') ?? '')
  const name = String(form.get('name') ?? '')
  if (!validEmail(email)) return signInPage(env, null, 'That does not look like an email address.', next)
  if (password.length < 10 || password.length > 200) {
    return signInPage(env, null, 'Choose a password of at least 10 characters.', next)
  }
  if (!cleanName(name, '')) return signInPage(env, null, 'Choose a name to show on your packs.', next)
  if (form.get('agree') !== 'yes' || form.get('age') !== 'yes') {
    return signInPage(env, null, 'To make an account, tick both boxes to accept the terms and confirm your age.', next)
  }
  const taken = await env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind(email).first()
  if (taken) return signInPage(env, null, 'There is already an account with that email. Sign in instead.', next)
  const id = await createUser(env, name, '', email, await hashPassword(password))
  await recordAgreement(request, env, id, REQUIRED, 'signup')
  return redirect(next, [['set-cookie', await startSession(request, env, id)]])
}

async function signIn(request: Request, env: Env): Promise<Response> {
  const form = await request.formData()
  const next = safeNext(String(form.get('next') ?? ''))
  const email = normaliseEmail(String(form.get('email') ?? ''))
  const password = String(form.get('password') ?? '')
  const key = `email:${email}`
  const locked = await throttled(env, key)
  if (locked) return signInPage(env, null, locked, next)
  const user = await env.DB.prepare('SELECT id, password FROM users WHERE email = ?')
    .bind(email)
    .first<{ id: string; password: string | null }>()
  // The same answer whether the address is unknown or the password wrong.
  if (!user?.password || !(await checkPassword(password, user.password))) {
    await noteFailure(env, key)
    return signInPage(env, null, 'That email and password do not match an account.', next)
  }
  await clearFailures(env, key)
  return redirect(next, [['set-cookie', await startSession(request, env, user.id)]])
}

async function oauthCallback(request: Request, env: Env, viewer: Viewer | null, name: ProviderName): Promise<Response> {
  const next = safeNext(oauthNext(request))
  const result = await finishOAuth(request, env, name)
  if (typeof result === 'string') return signInPage(env, viewer, result)
  const clear: [string, string] = ['set-cookie', clearOAuthCookie(request)]

  const known = await env.DB.prepare('SELECT user_id FROM identities WHERE provider = ? AND subject = ?')
    .bind(name, result.subject)
    .first<{ user_id: string }>()

  // Signed in already: this attaches another way of signing in to the account.
  if (viewer) {
    if (known && known.user_id !== viewer.id) {
      return accountPage(env, viewer, `That ${PROVIDERS[name].label} login already belongs to another account.`, true)
    }
    if (!known) {
      await env.DB.prepare('INSERT INTO identities (provider, subject, user_id) VALUES (?, ?, ?)')
        .bind(name, result.subject, viewer.id)
        .run()
    }
    return redirect('/account', [clear])
  }

  let userId = known?.user_id
  if (userId) {
    // Keep the picture current; the name is theirs to set here and is left alone.
    if (result.avatar) await env.DB.prepare('UPDATE users SET avatar = ? WHERE id = ?').bind(result.avatar, userId).run()
  } else {
    userId = await createUser(env, result.name, result.avatar, null, null)
    await env.DB.prepare('INSERT INTO identities (provider, subject, user_id) VALUES (?, ?, ?)')
      .bind(name, result.subject, userId)
      .run()
  }
  return redirect(next, [clear, ['set-cookie', await startSession(request, env, userId)]])
}

/**
 * Queues a pack that was published before screening existed, so that its
 * files are fingerprinted too and a re-upload of them is caught.
 */
async function screenOlder(env: Env): Promise<void> {
  const row = await env.DB.prepare(
    `SELECT ${PACK_COLUMNS} WHERE NOT EXISTS (SELECT 1 FROM screenings WHERE screenings.pack_id = packs.id) ORDER BY packs.created_at LIMIT 1`
  ).first<PackRow>()
  if (!row) return
  let pack: Pack | null = null
  if (row.has_pack) {
    try {
      const read = readPack(await (await env.PACKS.get(fileKey(row.id)))?.json())
      if (typeof read !== 'string') pack = read
    } catch {
      // A pack whose file cannot be read is screened by its words and pictures alone.
    }
  }
  await enqueue(env, row.id, wordsOf(row, pack, graphicsOf(row)), itemsOf(pack, graphicsOf(row), !!row.preview_video))
}

async function upload(request: Request, env: Env, viewer: Viewer, ctx: ExecutionContext): Promise<Response> {
  if (env.PACKS === NO_STORAGE) {
    return uploadPage(env, viewer, 'Publishing is not open yet - file storage for the site is still being set up.')
  }
  const limit = maxPackMb(env) * 1024 * 1024
  // Refused on its declared size before any of it is read.
  if (Number(request.headers.get('content-length') ?? 0) > limit + MAX_PREVIEW_BYTES + MAX_VIDEO_BYTES + 65536) {
    return uploadPage(env, viewer, `That pack is over the ${maxPackMb(env)} MB limit.`)
  }
  const waiting = await env.DB.prepare("SELECT COUNT(*) AS n FROM packs WHERE owner_id = ? AND status = 'pending'")
    .bind(viewer.id)
    .first<{ n: number }>()
  if ((waiting?.n ?? 0) >= MAX_PENDING) {
    return uploadPage(env, viewer, 'You already have ten packs waiting for review. Wait for those first.')
  }

  let form: FormData
  try {
    form = await request.formData()
  } catch {
    return uploadPage(env, viewer, 'That upload could not be read. Try again.')
  }
  const field = form.get('pack') as unknown
  const file = field instanceof File && field.size ? field : null
  const pictures = (form.getAll('graphics') as unknown[]).filter((g): g is File => g instanceof File && g.size > 0)
  const preview = form.get('preview') as unknown
  if (!file && !pictures.length) return uploadPage(env, viewer, 'Choose a scene pack, channel graphics, or both.')
  if (!(preview instanceof File) || !preview.size) return uploadPage(env, viewer, 'Add a preview image.')
  if (pictures.length > MAX_GRAPHICS) return uploadPage(env, viewer, `That is more than ${MAX_GRAPHICS} pictures.`)
  const total = (file?.size ?? 0) + pictures.reduce((sum, g) => sum + g.size, 0)
  if (total > limit) return uploadPage(env, viewer, `That pack is over the ${maxPackMb(env)} MB limit.`)
  if (preview.size > MAX_PREVIEW_BYTES) return uploadPage(env, viewer, 'The preview image is over 2 MB.')

  const previewBytes = new Uint8Array(await preview.arrayBuffer())
  const previewType = imageType(previewBytes)
  if (!previewType) return uploadPage(env, viewer, 'The preview has to be a PNG, JPEG or WebP image.')
  const video = await readVideo(form.get('video'))
  if (typeof video === 'string') return uploadPage(env, viewer, video)

  // Each picture is taken for what its bytes say it is, never for its name.
  const art: (Graphic & { data: Uint8Array })[] = []
  for (const [n, picture] of pictures.entries()) {
    if (picture.size > MAX_GRAPHIC_BYTES) return uploadPage(env, viewer, `${picture.name} is over ${MAX_GRAPHIC_BYTES / 1024 / 1024} MB.`)
    const data = new Uint8Array(await picture.arrayBuffer())
    const info = imageInfo(data)
    if (!info || !info.width || !info.height) return uploadPage(env, viewer, `${picture.name} is not a PNG, JPEG, GIF or WebP picture.`)
    const extension = info.type.split('/')[1].replace('jpeg', 'jpg')
    const name = `${safeName(picture.name.replace(/\.\w+$/, ''), `image-${n + 1}`)}.${extension}`
    art.push({ n, name, type: info.type, width: info.width, height: info.height, bytes: data.length, use: useOf(info.width, info.height), data })
  }

  let text = ''
  let pack: Pack | null = null
  if (file) {
    text = await file.text()
    let raw: unknown
    try {
      raw = JSON.parse(text)
    } catch {
      return uploadPage(env, viewer, 'That file is not a Hydracast pack.')
    }
    const read = readPack(raw)
    if (typeof read === 'string') return uploadPage(env, viewer, read)
    const odd = Object.values(read.assets).find((asset) => !ASSET_TYPES.test(asset.name))
    if (odd) return uploadPage(env, viewer, `This pack carries a file Hydracast would not use: ${odd.name}`)
    pack = read
  }
  const name = (pack?.name ?? String(form.get('name') ?? '')).replace(/[\u0000-\u001f]/g, '').trim().slice(0, 80)
  const description = (pack?.description ?? String(form.get('description') ?? '')).trim().slice(0, 1000)
  if (!name) return uploadPage(env, viewer, 'Give the pictures a name.')

  // Every upload is vouched for, and the creator terms are accepted once.
  if (form.get('rules') !== 'yes') return uploadPage(env, viewer, 'Confirm that the pack follows the Community Guidelines and is yours to share.')
  const accepted = await creatorAgreement(env, viewer.id)
  const age = String(form.get('creatorAge') ?? '')
  if (!accepted && (form.get('creator') !== 'yes' || (age !== 'adult' && age !== 'guardian'))) {
    return uploadPage(env, viewer, 'Accept the Creator and Seller Terms and say which age applies to you before publishing.')
  }

  // A price is only taken from an adult who can be paid for it.
  const seller = await env.DB.prepare('SELECT paypal_email FROM users WHERE id = ?').bind(viewer.id).first<{ paypal_email: string }>()
  const price = parsePrice(String(form.get('price') ?? ''))
  if (price === null) return uploadPage(env, viewer, 'The price has to be empty, or between 1.00 and 500.00.')
  if (price > 0 && (!salesOpen(env) || !seller?.paypal_email || (accepted?.age ?? age) !== 'adult')) {
    return uploadPage(env, viewer, `Selling needs you to be ${SELLER_AGE} or older, with your PayPal address on your account page.`)
  }

  // Every kind ticked, in the order they are offered; a pack that names none
  // is filed by what it carries.
  const ticked = new Set(form.getAll('category').map(String))
  const kinds = Object.keys(CATEGORIES).filter((k) => ticked.has(k))
  if (!kinds.length) kinds.push(pack ? 'scene' : 'emotes')
  const tags = String(form.get('tags') ?? '')
    .split(',')
    .map((tag) => tag.replace(/[^\w\- ]+/g, '').trim().toLowerCase())
    .filter(Boolean)
    .slice(0, 8)
    .join(', ')

  const id = crypto.randomUUID()
  if (pack) await env.PACKS.put(fileKey(id), text, { httpMetadata: { contentType: 'application/octet-stream' } })
  for (const g of art) await env.PACKS.put(graphicKey(id, g.n), g.data, { httpMetadata: { contentType: g.type } })
  await env.PACKS.put(previewKey(id), previewBytes, { httpMetadata: { contentType: previewType } })
  if (video) await env.PACKS.put(videoKey(id), video.bytes, { httpMetadata: { contentType: video.type } })
  await env.DB.prepare(
    `INSERT INTO packs (id, owner_id, name, description, category, categories, tags, canvas_w, canvas_h, scenes, hosts,
       files, has_transition, bytes, preview_type, status, created_at, price_cents, preview_video, graphics, has_pack)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)`
  )
    .bind(
      id,
      viewer.id,
      name,
      description,
      kinds[0],
      JSON.stringify(kinds),
      tags,
      pack?.canvas.width ?? 0,
      pack?.canvas.height ?? 0,
      JSON.stringify(pack ? pack.scenes.map((scene) => scene.name.slice(0, 60)).slice(0, 40) : []),
      JSON.stringify(pack ? hostsOf(pack) : []),
      pack ? Object.keys(pack.assets).length : art.length,
      pack?.transition ? 1 : 0,
      // The scene file's size, or for pictures alone, all of them together.
      file?.size ?? art.reduce((sum, g) => sum + g.bytes, 0),
      previewType,
      Date.now(),
      price,
      video?.type ?? '',
      JSON.stringify(art.map(({ data: _data, ...g }) => g)),
      pack ? 1 : 0
    )
    .run()
  if (!accepted) await recordAgreement(request, env, viewer.id, ['creator'], 'upload', { age: age as 'adult' | 'guardian' })
  // The creator's word that this pack follows the rules, kept with the pack's id.
  await recordAgreement(request, env, viewer.id, ['guidelines'], 'upload', { subject: id })
  // What the upload says is screened now; its files straight after, off the creator's time.
  await enqueue(env, id, wordsOf({ name, description, tags }, pack, art), itemsOf(pack, art, !!video))
  ctx.waitUntil(runScreening(env, SCREEN_STORE, SCREEN_MS, id).catch(() => undefined))
  return redirect(`/packs/${id}?sent=1`)
}

/**
 * A preview video from a form: nothing when none was chosen, the reason when
 * it will not do, else its bytes and type - judged by its contents, not its name.
 */
async function readVideo(field: unknown): Promise<{ bytes: Uint8Array; type: string } | null | string> {
  if (!(field instanceof File) || !field.size) return null
  if (field.size > MAX_VIDEO_BYTES) return `The preview video is over ${MAX_VIDEO_BYTES / 1024 / 1024} MB.`
  const bytes = new Uint8Array(await field.arrayBuffer())
  const type = videoType(bytes)
  return type ? { bytes, type } : 'The preview video has to be a WebM or MP4 file.'
}

/** Adds, replaces or removes a pack's preview video. Its owner's to change, or a reviewer's. */
async function changeVideo(request: Request, env: Env, viewer: Viewer, id: string): Promise<Response> {
  const pack = await getPack(env, id)
  if (!pack) return notFound(viewer)
  if (!viewer.admin && pack.owner_id !== viewer.id) return forbidden(viewer)
  if (env.PACKS === NO_STORAGE) return packPage(env, pack, viewer, 'File storage for the site is still being set up.', true)
  if (Number(request.headers.get('content-length') ?? 0) > MAX_VIDEO_BYTES + 65536) {
    return packPage(env, pack, viewer, `The preview video is over ${MAX_VIDEO_BYTES / 1024 / 1024} MB.`, true)
  }
  let form: FormData
  try {
    form = await request.formData()
  } catch {
    return packPage(env, pack, viewer, 'That upload could not be read. Try again.', true)
  }
  if (form.get('remove')) {
    await env.PACKS.delete(videoKey(id))
    await env.DB.prepare("UPDATE packs SET preview_video = '' WHERE id = ?").bind(id).run()
    return packPage(env, { ...pack, preview_video: '' }, viewer, 'The preview video was removed.')
  }
  const video = await readVideo(form.get('video'))
  if (!video) return packPage(env, pack, viewer, 'Choose a video to upload.', true)
  if (typeof video === 'string') return packPage(env, pack, viewer, video, true)
  await env.PACKS.put(videoKey(id), video.bytes, { httpMetadata: { contentType: video.type } })
  await env.DB.prepare('UPDATE packs SET preview_video = ? WHERE id = ?').bind(video.type, id).run()
  return packPage(env, { ...pack, preview_video: video.type }, viewer, 'Preview video saved.')
}

async function removePack(env: Env, viewer: Viewer, id: string): Promise<Response> {
  const pack = await getPack(env, id)
  if (!pack) return notFound(viewer)
  if (!viewer.admin && pack.owner_id !== viewer.id) return forbidden(viewer)
  // What has been bought stays bought: a pack with buyers comes off sale and
  // out of the listings, but its file is kept for the accounts that own it.
  const sold = await env.DB.prepare('SELECT 1 FROM purchases WHERE pack_id = ? LIMIT 1').bind(id).first()
  let done = 'deleted'
  if (sold) {
    await env.DB.prepare("UPDATE packs SET status = 'withdrawn' WHERE id = ?").bind(id).run()
    done = 'taken off sale; those who bought it keep it'
  } else {
    await env.DB.batch([
      env.DB.prepare('DELETE FROM saved_packs WHERE pack_id = ?').bind(id),
      env.DB.prepare('DELETE FROM screenings WHERE pack_id = ?').bind(id),
      env.DB.prepare('DELETE FROM packs WHERE id = ?').bind(id)
    ])
    await env.PACKS.delete([fileKey(id), previewKey(id), videoKey(id), ...graphicsOf(pack).map((g) => graphicKey(id, g.n))])
  }
  const said = `${pack.name} was ${done}.`
  return viewer.id === pack.owner_id ? accountPage(env, viewer, said) : adminPage(env, viewer, said)
}

/* -------------------------------------------------------------- reports ---*/

const REPORT_REASONS: Record<string, string> = {
  sexual: 'Sexual or suggestive content, or nudity',
  minors: 'Anything sexualising or endangering children',
  hate: 'Hate or harassment',
  violence: 'Violence, gore or self-harm',
  illegal: 'Something illegal',
  copyright: 'It uses my work, or someone else\'s, without permission',
  harmful: 'It does something harmful - malware, tracking, redirects',
  misleading: 'It is not what its page says, or it is spam',
  other: 'Something else'
}
/** The reasons looked at first. */
const URGENT = new Set(['minors', 'sexual', 'illegal', 'harmful'])

function reportPage(viewer: Viewer | null, pack: PackRow, error = ''): Response {
  const body = html`
    <div class="box narrow">
      <h1>Report ${pack.name}</h1>
      <p class="sub">
        Reports go straight to the people who review packs. Tell us what is wrong and we will look at it - serious
        reports first. If you are reporting your own work being copied, say so and give us a way to check.
      </p>
      <form class="stack" method="post" action="/packs/${pack.id}/report">
        <fieldset>
          <legend>What is wrong with it?</legend>
          ${Object.entries(REPORT_REASONS).map(
            ([id, label]) => html`<label class="check"><input type="radio" name="reason" value="${id}" required /> <span>${label}</span></label>`
          )}
        </fieldset>
        <label>Anything else we should know <span class="hint">Optional. Where in the pack, what it does, who owns the work.</span>
          <textarea name="details" rows="4" maxlength="1500"></textarea>
        </label>
        <button class="primary">Send the report</button>
        <span class="hint">
          ${viewer ? 'Your account is noted with the report, but never shown to the creator.' : 'You do not need an account to report a pack.'}
          See the <a href="/guidelines"><u>Community Guidelines</u></a>.
        </span>
      </form>
    </div>
  `
  return respond(page(`Report ${pack.name}`, viewer, body, error ? { text: error, bad: true } : undefined), error ? 400 : 200)
}

async function submitReport(request: Request, env: Env, viewer: Viewer | null, id: string): Promise<Response> {
  const pack = await getPack(env, id)
  if (!pack || pack.status !== 'approved') return notFound(viewer)
  const form = await request.formData()
  const reason = String(form.get('reason') ?? '')
  if (!REPORT_REASONS[reason]) return reportPage(viewer, pack, 'Choose what is wrong with the pack.')
  // A handful an hour from one place is plenty; more is someone flooding the queue.
  const ip = request.headers.get('cf-connecting-ip') ?? ''
  const key = `report:${viewer?.id ?? ip}`
  const locked = await throttled(env, key)
  if (locked) return reportPage(viewer, pack, 'You have sent a lot of reports just now. Try again in a little while.')
  await noteFailure(env, key)
  await env.DB.prepare('INSERT INTO reports (id, pack_id, reporter_id, reason, details, ip, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(crypto.randomUUID(), id, viewer?.id ?? null, reason, String(form.get('details') ?? '').trim().slice(0, 1500), ip, Date.now())
    .run()
  return packPage(env, pack, viewer, 'Thank you - your report was sent to the reviewers.')
}

interface ReportRow {
  id: string
  pack_id: string
  reason: string
  details: string
  created_at: number
  pack_name: string
  owner_name: string
  reports: number
}

async function reportsSection(env: Env): Promise<Safe> {
  const { results } = await env.DB.prepare(
    `SELECT reports.id, reports.pack_id, reports.reason, reports.details, reports.created_at, packs.name AS pack_name,
       users.name AS owner_name, (SELECT COUNT(*) FROM reports r WHERE r.pack_id = reports.pack_id AND r.status = 'open') AS reports
     FROM reports JOIN packs ON packs.id = reports.pack_id JOIN users ON users.id = packs.owner_id
     WHERE reports.status = 'open' ORDER BY reports.created_at ASC LIMIT 100`
  ).all<ReportRow>()
  const sorted = [...results].sort((a, b) => Number(URGENT.has(b.reason)) - Number(URGENT.has(a.reason)))
  return html`
    <h2>Reports</h2>
    ${sorted.length
      ? html`<div class="rows">
          ${sorted.map(
            (r) => html`<div class="row">
              <img class="thumb" src="/packs/${r.pack_id}/preview" alt="" />
              <div class="grow">
                <a href="/packs/${r.pack_id}"><b>${r.pack_name}</b></a> by ${r.owner_name}
                ${URGENT.has(r.reason) ? html`<span class="status rejected">urgent</span>` : ''}
                <div class="hint">${REPORT_REASONS[r.reason] ?? r.reason} - ${day(r.created_at)} - ${r.reports} open report${r.reports === 1 ? '' : 's'} on this pack</div>
                ${r.details ? html`<div class="hint">"${r.details}"</div>` : ''}
              </div>
              <form method="post" action="/admin/reports/${r.id}">
                <button name="action" value="dismiss">Dismiss</button>
                <button name="action" value="remove" class="danger">Remove the pack</button>
              </form>
            </div>`
          )}
        </div>`
      : html`<div class="empty">No open reports.</div>`}
  `
}

/** Dismisses a report, or takes the pack down and closes every report on it. */
async function handleReport(request: Request, env: Env, viewer: Viewer, id: string): Promise<Response> {
  const action = String((await request.formData()).get('action') ?? '')
  const report = await env.DB.prepare('SELECT pack_id, reason FROM reports WHERE id = ?').bind(id).first<{ pack_id: string; reason: string }>()
  if (!report) return adminPage(env, viewer, 'That report has gone.')
  const now = Date.now()
  if (action === 'remove') {
    await env.DB.batch([
      env.DB.prepare("UPDATE packs SET status = 'rejected', reason = ?, reviewed_at = ? WHERE id = ?").bind(
        `Removed after a report: ${REPORT_REASONS[report.reason] ?? report.reason}. See the Community Guidelines.`,
        now,
        report.pack_id
      ),
      env.DB.prepare("UPDATE reports SET status = 'removed', handled_at = ? WHERE pack_id = ? AND status = 'open'").bind(now, report.pack_id)
    ])
    return adminPage(env, viewer, 'The pack was taken down and its reports closed. Refund any buyers from their orders if it was sold.')
  }
  await env.DB.prepare("UPDATE reports SET status = 'dismissed', handled_at = ? WHERE id = ?").bind(now, id).run()
  return adminPage(env, viewer, 'The report was dismissed.')
}

async function review(request: Request, env: Env, viewer: Viewer, id: string): Promise<Response> {
  const form = await request.formData()
  const decision = String(form.get('decision') ?? '')
  if (decision !== 'approved' && decision !== 'rejected') return adminPage(env, viewer)
  const pack = await getPack(env, id)
  if (!pack) return notFound(viewer)
  await env.DB.prepare('UPDATE packs SET status = ?, reason = ?, reviewed_at = ? WHERE id = ?')
    .bind(decision, decision === 'rejected' ? String(form.get('reason') ?? '').trim().slice(0, 200) : '', Date.now(), id)
    .run()
  return adminPage(env, viewer, `${pack.name} was ${decision}.`)
}

async function download(env: Env, viewer: Viewer | null, id: string, ctx: ExecutionContext): Promise<Response> {
  const pack = await getPack(env, id)
  if (!pack || !maySee(pack, viewer) || !pack.has_pack) return notFound(viewer)
  // The file of a paid pack goes only to its creator and to reviewers. Buyers
  // get it through the app, never as something that can be passed on.
  if (pack.price_cents > 0 && !(viewer && (viewer.admin || viewer.id === pack.owner_id))) return notFound(viewer)
  const object = await env.PACKS.get(fileKey(id))
  if (!object) return notFound(viewer)
  // Counted for listed packs only, so a review does not inflate the number.
  if (pack.status === 'approved') {
    ctx.waitUntil(env.DB.prepare('UPDATE packs SET downloads = downloads + 1 WHERE id = ?').bind(id).run())
  }
  const name = pack.name.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || 'pack'
  return new Response(object.body, {
    headers: {
      'content-type': 'application/octet-stream',
      'content-disposition': `attachment; filename="${name}.${PACK_EXTENSION}"`,
      'content-length': String(object.size),
      'x-content-type-options': 'nosniff',
      'cache-control': 'no-store'
    }
  })
}

async function previewImage(env: Env, viewer: Viewer | null, id: string): Promise<Response> {
  const pack = await getPack(env, id)
  if (!pack || !(maySee(pack, viewer) || (viewer && (await owns(env, viewer.id, pack))))) {
    return new Response('Not found', { status: 404 })
  }
  const object = await env.PACKS.get(previewKey(id))
  if (!object) return new Response('Not found', { status: 404 })
  return new Response(object.body, {
    headers: {
      'content-type': pack.preview_type,
      'x-content-type-options': 'nosniff',
      'cache-control': pack.status === 'approved' ? 'public, max-age=3600' : 'no-store'
    }
  })
}

/**
 * A pack's preview video. Answered in parts when asked for a range, which is
 * how a video element seeks and loops - Safari will not play one without it.
 */
async function previewVideo(request: Request, env: Env, viewer: Viewer | null, id: string): Promise<Response> {
  const pack = await getPack(env, id)
  if (!pack || !pack.preview_video || !(maySee(pack, viewer) || (viewer && (await owns(env, viewer.id, pack))))) {
    return new Response('Not found', { status: 404 })
  }
  const headers: Record<string, string> = {
    'content-type': pack.preview_video,
    'accept-ranges': 'bytes',
    'x-content-type-options': 'nosniff',
    'cache-control': pack.status === 'approved' ? 'public, max-age=3600' : 'no-store'
  }
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') ?? '')
  if (!range || (!range[1] && !range[2])) {
    const object = await env.PACKS.get(videoKey(id))
    if (!object) return new Response('Not found', { status: 404 })
    return new Response(object.body, { headers: { ...headers, 'content-length': String(object.size) } })
  }
  const head = await env.PACKS.head(videoKey(id))
  if (!head) return new Response('Not found', { status: 404 })
  const size = head.size
  // "bytes=-500" is the last 500 bytes; "bytes=500-" from 500 to the end.
  const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]))
  const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1
  if (start > end || start >= size) {
    return new Response(null, { status: 416, headers: { ...headers, 'content-range': `bytes */${size}` } })
  }
  const object = await env.PACKS.get(videoKey(id), { range: { offset: start, length: end - start + 1 } })
  if (!object) return new Response('Not found', { status: 404 })
  return new Response(object.body, {
    status: 206,
    headers: { ...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': String(end - start + 1) }
  })
}

/** The catalogue as data, for Hydracast to browse from inside the app one day. */
async function apiPacks(request: Request, env: Env): Promise<Response> {
  const origin = new URL(request.url).origin
  const { results } = await env.DB.prepare(
    `SELECT ${PACK_COLUMNS} WHERE packs.status = 'approved' ORDER BY packs.created_at DESC LIMIT 100`
  ).all<PackRow>()
  return Response.json(
    results.map((pack) => ({
      id: pack.id,
      name: pack.name,
      description: pack.description,
      category: pack.category,
      categories: kindsOf(pack),
      creator: pack.owner_name,
      bytes: pack.bytes,
      downloads: pack.downloads,
      priceCents: pack.price_cents,
      currency: currencyOf(env),
      page: `${origin}/packs/${pack.id}`,
      preview: `${origin}/packs/${pack.id}/preview`,
      video: pack.preview_video ? `${origin}/packs/${pack.id}/video` : null,
      download: pack.price_cents || !pack.has_pack ? null : `${origin}/packs/${pack.id}/download`,
      graphics: graphicsOf(pack).length && !pack.price_cents ? `${origin}/packs/${pack.id}/graphics` : null
    })),
    { headers: { 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=60' } }
  )
}

/* -------------------------------------------------------------- landing ---*/

async function landing(env: Env, viewer: Viewer | null): Promise<Response> {
  const { results: popular } = await env.DB.prepare(
    `SELECT ${PACK_COLUMNS} WHERE packs.status = 'approved' ORDER BY packs.downloads DESC, packs.created_at DESC LIMIT 8`
  ).all<PackRow>()
  const { results: newest } = await env.DB.prepare(
    `SELECT ${PACK_COLUMNS} WHERE packs.status = 'approved' ORDER BY packs.created_at DESC LIMIT 12`
  ).all<PackRow>()
  // Only what the popular shelf is not already showing.
  const fresh = newest.filter((p) => !popular.some((q) => q.id === p.id)).slice(0, 4)
  const counts = await categoryCounts(env)
  const { results: creators } = await env.DB.prepare(
    `SELECT users.id, users.name, users.avatar, COUNT(*) AS packs, COALESCE(SUM(packs.downloads), 0) AS downloads
     FROM packs JOIN users ON users.id = packs.owner_id WHERE packs.status = 'approved'
     GROUP BY users.id ORDER BY downloads DESC, packs DESC LIMIT 6`
  ).all<{ id: string; name: string; avatar: string; packs: number; downloads: number }>()
  const [w1, w2, w3] = popular
  const shot = (pack: PackRow | undefined, cls: string): Safe | string =>
    pack
      ? html`<a class="win ${cls}" href="/packs/${pack.id}" title="${pack.name}"><div class="bar"><i></i><i></i><i></i></div><img src="/packs/${pack.id}/preview" alt="" /></a>`
      : ''
  const body = html`
    <section class="hero">
      <div>
        <span class="eyebrow"><b>Free</b> From the community, to the community</span>
        <h1>One stream in. <span>Every platform out.</span></h1>
        <p class="lead">
          Build your stream from scenes and sources, and send it to Twitch, YouTube, Kick and more at once -
          with chat, alerts and viewer counts from all of them in one window. Its scenes, alerts and
          emotes are made and shared by the streamers who use it.
        </p>
        <div class="ctas">
          <a class="btn primary big" href="/download">${icon('download', 18)} Download for Windows</a>
          ${viewer
            ? html`<a class="btn big" href="/library">${icon('library', 18)} Your library</a>`
            : html`<a class="btn big" href="/signin">${icon('user', 18)} Create your account</a>`}
        </div>
        <p class="fine">
          Windows 10 and 11. <a href="/download/portable">Or get the portable version</a> - one file that runs without installing.
        </p>
      </div>
      <div class="stage">
        <span class="live">LIVE</span>
        ${w1 ? html`${shot(w1, 'w1')}${shot(w2, 'w2')}${shot(w3, 'w3')}` : html`<div class="logo"><img src="/icon-192.png" alt="" /></div>`}
      </div>
    </section>

    <div class="platforms">
      <span class="label">Go live on</span>
      <span class="p twitch">Twitch</span>
      <span class="p youtube">YouTube</span>
      <span class="p kick">Kick</span>
      <span class="p facebook">Facebook</span>
      <span class="p trovo">Trovo</span>
      <span class="p tiktok">TikTok</span>
      <span class="p rtmp">Any RTMP server</span>
    </div>

    ${popular.length
      ? html`<div class="shelf">
            <h2>${icon('trending', 20)} Popular packs</h2>
            <a class="more" href="/packs?sort=popular">See all ${icon('arrow', 14)}</a>
          </div>
          <div class="grid">${popular.map(card)}</div>`
      : ''}

    <section class="community">
      <div class="intro">
        <span class="eyebrow"><b>Community</b> Made by streamers, for streamers</span>
        <h2>From the community, <span class="grad">to the community</span></h2>
        <p>
          Hydracast is free, and so is everything most people share on it. Every overlay, alert, emote and
          banner here was made by someone who streams, and checked by a person before it was listed.
        </p>
      </div>
      <div class="pillars">
        <div class="pillar"><span class="ic">${icon('upload', 22)}</span><b>Anyone can publish</b><span>Export your scenes from Hydracast, or upload pictures for a channel page, and share them with everyone.</span></div>
        <div class="pillar"><span class="ic">${icon('shield', 22)}</span><b>Checked by people</b><span>Nothing is listed until someone has looked at it. A pack can only use the files inside it.</span></div>
        <div class="pillar"><span class="ic">${icon('heart', 22)}</span>${salesOpen(env)
          ? html`<b>Free first, fair when not</b><span>Most packs cost nothing. When a creator sells one, they keep what is left after PayPal and a ${env.COMMISSION_PERCENT || '10'}% share that keeps the site running.</span>`
          : html`<b>Free, all of it</b><span>Every pack here costs nothing. Creators share their work with the community, and nobody is charged.</span>`}</div>
      </div>
      ${creators.length
        ? html`<div class="creators">
            <span class="label">${icon('users', 16)} Creators in the community</span>
            ${creators.map(
              (c) => html`<a class="maker" href="/u/${c.id}">
                ${c.avatar ? html`<img class="avatar" src="${c.avatar}" alt="" />` : html`<span class="initial">${c.name.slice(0, 1).toUpperCase()}</span>`}
                <span><b>${c.name}</b><small>${c.packs} pack${c.packs === 1 ? '' : 's'} - ${count(c.downloads)} download${c.downloads === 1 ? '' : 's'}</small></span>
              </a>`
            )}
            <a class="maker join" href="/upload"><span class="initial">${icon('plus', 16)}</span><span><b>You?</b><small>Publish your first pack</small></span></a>
          </div>`
        : ''}
    </section>

    ${[
      ['For your stream', 'Scenes, alerts and transitions that go straight into Hydracast', STREAM_KINDS],
      ['For your channel page', 'Emotes, stickers, banners and panels for Twitch and Kick', CHANNEL_KINDS]
    ].map(
      ([title, line, group]) => html`<div class="shelf">
          <h2>${icon(group === STREAM_KINDS ? 'monitor' : 'smile', 20)} ${title as string} <small>${line as string}</small></h2>
        </div>
        <div class="tiles">
          ${(group as string[]).map(
            (id) => html`<a class="tile ${id}" href="/packs?category=${id}">
              <span class="ic">${icon(CATEGORY_ICONS[id], 22)}</span>
              <b>${CATEGORIES[id]}</b>
              <span>${counts[id] ? `${counts[id]} pack${counts[id] === 1 ? '' : 's'} - ` : ''}${CATEGORY_BLURBS[id]}</span>
            </a>`
          )}
        </div>`
    )}

    ${fresh.length
      ? html`<div class="shelf">
            <h2>${icon('clock', 20)} Just added</h2>
            <a class="more" href="/packs">See all ${icon('arrow', 14)}</a>
          </div>
          <div class="grid">${fresh.map(card)}</div>`
      : ''}

    <div class="shelf"><h2>${icon('zap', 20)} Everything in one window</h2></div>
    <div class="features">
      <div class="feature"><span class="ic">${icon('monitor', 22)}</span><b>A studio built in</b><span>Scenes, sources, a mixer, transitions and alert boxes. No other software needed.</span></div>
      <div class="feature"><span class="ic">${icon('broadcast', 22)}</span><b>Everywhere at once</b><span>One encode, relayed to every destination, each at its own bitrate.</span></div>
      <div class="feature"><span class="ic">${icon('layers', 22)}</span><b>Packs from creators</b><span>Overlays, alerts and whole themes, added to your scenes in one click.</span></div>
      <div class="feature"><span class="ic">${icon('cloud', 22)}</span><b>Yours on every PC</b><span>Your scenes and your library follow your account.</span></div>
    </div>

    <div class="shelf"><h2>${icon('check', 20)} Getting set up</h2></div>
    <ol class="steps">
      <li><a href="/download">Download Hydracast</a> and install it.</li>
      <li><a href="/signin">Create an account</a> here - with Twitch, Google, Kick or an email address.</li>
      <li>In Hydracast, open <b>Account</b> and press <b>Sign in</b>. It shows a code; confirm it in your browser.</li>
      <li>Add packs to your library here, then press <b>Add to my scenes</b> in Hydracast. Your scenes are backed up too.</li>
    </ol>

    <section class="cta">
      <div>
        <h2>Made something for your stream?</h2>
        <p>
          Give back to the community: publish it here for every Hydracast streamer to find.
          ${salesOpen(env) ? `Share them free, or sell them - you keep what is left after PayPal's fee and a ${env.COMMISSION_PERCENT || '10'}% commission.` : 'Packs are free to publish and free to share.'}
        </p>
      </div>
      <a class="btn primary big" href="/upload">${icon('upload', 18)} Publish a pack</a>
    </section>
  `
  return respond(page('Multistream studio', viewer, body))
}

/**
 * The installer: wherever DOWNLOAD_URL says, or the copy kept in this site's
 * storage. The portable build, which runs without installing, is only ever
 * kept here.
 */
async function installer(env: Env, portable = false): Promise<Response> {
  if (!portable && env.DOWNLOAD_URL && /^https:\/\//.test(env.DOWNLOAD_URL)) return Response.redirect(env.DOWNLOAD_URL, 302)
  const name = portable ? 'Hydracast-Portable.exe' : 'Hydracast-Setup.exe'
  const object = await env.PACKS.get(`releases/${name}`)
  if (!object) {
    return respond(page('Download', null, html`<div class="empty">The ${portable ? 'portable version' : 'installer'} has not been published here yet.</div>`), 404)
  }
  return new Response(object.body, {
    headers: {
      'content-type': 'application/octet-stream',
      'content-disposition': `attachment; filename="${name}"`,
      'content-length': String(object.size),
      'cache-control': 'public, max-age=300'
    }
  })
}

/**
 * What installed copies of Hydracast read to update themselves: `latest.yml`,
 * which names the newest version and its installer's hash, and that installer.
 * Nothing else under /updates exists.
 */
async function updateFile(env: Env, name: string): Promise<Response> {
  const announcement = name === 'latest.yml'
  if (!announcement && !/^Hydracast-Setup-\d+\.\d+\.\d+\.exe$/.test(name)) return new Response('Not found', { status: 404 })
  const object = await env.PACKS.get(`releases/${name}`)
  if (!object) return new Response('Not found', { status: 404 })
  return new Response(object.body, {
    headers: {
      'content-type': announcement ? 'text/yaml; charset=utf-8' : 'application/octet-stream',
      'content-length': String(object.size),
      'x-content-type-options': 'nosniff',
      // The announcement changes with each release; an installer of a given version never does.
      'cache-control': announcement ? 'no-cache' : 'public, max-age=86400'
    }
  })
}

/* -------------------------------------------------------------- library ---*/

async function libraryPage(env: Env, viewer: Viewer, bought: string | null): Promise<Response> {
  const { results } = await env.DB.prepare(
    `SELECT ${PACK_COLUMNS} JOIN purchases ON purchases.pack_id = packs.id
     WHERE purchases.user_id = ? AND purchases.status = 'paid' ORDER BY purchases.paid_at DESC`
  )
    .bind(viewer.id)
    .all<PackRow>()
  const { results: kept } = await env.DB.prepare(
    `SELECT ${PACK_COLUMNS} JOIN saved_packs ON saved_packs.pack_id = packs.id
     WHERE saved_packs.user_id = ? AND packs.status = 'approved' ORDER BY saved_packs.added_at DESC`
  )
    .bind(viewer.id)
    .all<PackRow>()
  const all = [...results, ...kept]
  const body = html`
    <section class="banner">
      <h1>Your library</h1>
      <p>
        Packs you have added or bought. Open Hydracast, sign in under <b>Account</b>, and press
        <b>Add to my scenes</b> next to any of them. Receipts are under <a href="/orders"><u>Orders</u></a>.
      </p>
      <div class="count"><b>${all.length}</b>${all.length === 1 ? 'pack' : 'packs'}</div>
    </section>
    ${all.length
      ? html`<div class="grid">${all.map(card)}</div>`
      : html`<div class="empty">Nothing here yet. <a href="/packs"><u>Browse packs</u></a> and press <b>Add to library</b> on any you like.</div>`}
  `
  const just = bought ? results.find((p) => p.id === bought) : undefined
  return respond(page('Library', viewer, body, just ? { text: `${just.name} is yours. It is waiting in Hydracast under Library.` } : undefined))
}

/* --------------------------------------------------------------- buying ---*/

async function startPurchase(request: Request, env: Env, viewer: Viewer, id: string): Promise<Response> {
  const pack = await getPack(env, id)
  if (!pack || pack.status !== 'approved') return notFound(viewer)
  if (!pack.price_cents) return redirect(`/packs/${id}`)
  if (await owns(env, viewer.id, pack)) return redirect('/library')
  if (!salesOpen(env)) return packPage(env, pack, viewer, 'Sales are not open yet.', true)

  const purchase = crypto.randomUUID()
  const origin = new URL(request.url).origin
  await env.DB.prepare(
    `INSERT INTO purchases (id, user_id, pack_id, seller_id, price_cents, status, created_at)
     VALUES (?, ?, ?, ?, ?, 'created', ?)`
  )
    .bind(purchase, viewer.id, pack.id, pack.owner_id, pack.price_cents, Date.now())
    .run()
  try {
    const order = await createOrder(
      env,
      purchase,
      `${pack.name} - Hydracast pack`,
      pack.price_cents,
      `${origin}/purchases/${purchase}/return`,
      `${origin}/purchases/${purchase}/cancel`
    )
    await env.DB.prepare('UPDATE purchases SET paypal_order = ? WHERE id = ?').bind(order.order, purchase).run()
    return new Response(null, { status: 303, headers: { location: order.approve, 'cache-control': 'no-store' } })
  } catch (err) {
    await env.DB.prepare('DELETE FROM purchases WHERE id = ?').bind(purchase).run()
    return packPage(env, pack, viewer, `The payment could not be started: ${(err as Error).message}`, true)
  }
}

/**
 * The buyer comes back from PayPal. Ownership is recorded only once PayPal
 * confirms the money was taken - coming back to this address proves nothing.
 */
async function finishPurchase(request: Request, env: Env, viewer: Viewer, id: string, returned: boolean): Promise<Response> {
  const purchase = await env.DB.prepare('SELECT * FROM purchases WHERE id = ? AND user_id = ?')
    .bind(id, viewer.id)
    .first<{ id: string; pack_id: string; price_cents: number; paypal_order: string; status: string }>()
  if (!purchase) return notFound(viewer)
  const pack = await getPack(env, purchase.pack_id)
  if (!pack) return notFound(viewer)
  if (purchase.status === 'paid') return redirect(`/library?bought=${pack.id}`)
  if (!returned) {
    await env.DB.prepare("DELETE FROM purchases WHERE id = ? AND status = 'created'").bind(id).run()
    return packPage(env, pack, viewer, 'The payment was cancelled. Nothing was charged.', true)
  }
  if (new URL(request.url).searchParams.get('token') !== purchase.paypal_order) {
    return packPage(env, pack, viewer, 'That payment does not belong to this purchase.', true)
  }
  const captured = await captureOrder(env, purchase.paypal_order, purchase.id, purchase.price_cents)
  if (typeof captured === 'string') {
    return packPage(env, pack, viewer, `The payment did not go through: ${captured}. Nothing was added to your library.`, true)
  }
  const split = splitSale(env, purchase.price_cents, captured.feeCents)
  await env.DB.prepare(
    `UPDATE purchases SET status = 'paid', paid_at = ?, fee_cents = ?, commission_cents = ?, tax_cents = ?, seller_cents = ?, paypal_capture = ?
     WHERE id = ? AND status = 'created'`
  )
    .bind(Date.now(), split.fee, split.commission, split.tax, split.seller, captured.captureId, id)
    .run()
  return redirect(`/library?bought=${pack.id}`)
}

/* --------------------------------------------------------------- orders ---*/

interface OrderRow {
  id: string
  user_id: string
  seller_id: string
  pack_id: string
  price_cents: number
  fee_cents: number
  commission_cents: number
  tax_cents: number
  seller_cents: number
  paypal_order: string
  status: string
  payout_id: string | null
  paid_at: number | null
  created_at: number
  pack_name: string
  buyer_name: string
  seller_name: string
}

const ORDER_COLUMNS = `purchases.*, packs.name AS pack_name, buyer.name AS buyer_name, seller.name AS seller_name
  FROM purchases
  JOIN packs ON packs.id = purchases.pack_id
  JOIN users AS buyer ON buyer.id = purchases.user_id
  JOIN users AS seller ON seller.id = purchases.seller_id`

/** Short enough to read out, and the same on the buyer's receipt as on the seller's list. */
const orderNumber = (id: string): string => `HC-${id.slice(0, 8).toUpperCase()}`

/** What an account has bought and what it has sold, each with its receipt. */
async function ordersPage(env: Env, viewer: Viewer): Promise<Response> {
  const currency = currencyOf(env)
  const { results: bought } = await env.DB.prepare(
    `SELECT ${ORDER_COLUMNS} WHERE purchases.user_id = ? AND purchases.status != 'created' ORDER BY purchases.paid_at DESC LIMIT 200`
  )
    .bind(viewer.id)
    .all<OrderRow>()
  const { results: sold } = await env.DB.prepare(
    `SELECT ${ORDER_COLUMNS} WHERE purchases.seller_id = ? AND purchases.status != 'created' ORDER BY purchases.paid_at DESC LIMIT 200`
  )
    .bind(viewer.id)
    .all<OrderRow>()
  const body = html`
    <h1>Orders</h1>
    <p class="sub">Everything you have bought, and every sale of your own packs.</p>
    <h2>Purchases</h2>
    ${bought.length
      ? html`<table class="money">
          <tr><th>Order</th><th>Date</th><th>Pack</th><th>Seller</th><th class="n">Paid</th><th></th></tr>
          ${bought.map(
            (o) => html`<tr>
              <td>${orderNumber(o.id)}</td>
              <td>${day(o.paid_at ?? o.created_at)}</td>
              <td><a href="/packs/${o.pack_id}"><u>${o.pack_name}</u></a></td>
              <td>${o.seller_name}</td>
              <td class="n">${money(o.price_cents, currency)}${o.status === 'refunded' ? ' (refunded)' : ''}</td>
              <td class="n"><a href="/orders/${o.id}"><u>Receipt</u></a></td>
            </tr>`
          )}
        </table>`
      : html`<div class="empty">You have not bought anything yet.</div>`}
    <h2>Sales</h2>
    ${sold.length
      ? html`<table class="money">
          <tr>
            <th>Order</th><th>Date</th><th>Pack</th><th>Buyer</th><th class="n">Price</th><th class="n">PayPal fee</th>
            <th class="n">Commission</th><th class="n">Tax</th><th class="n">You earn</th><th>Paid out</th><th></th>
          </tr>
          ${sold.map(
            (o) => html`<tr>
              <td>${orderNumber(o.id)}</td>
              <td>${day(o.paid_at ?? o.created_at)}</td>
              <td>${o.pack_name}</td>
              <td>${o.buyer_name}</td>
              <td class="n">${money(o.price_cents, currency)}</td>
              <td class="n">${money(o.fee_cents, currency)}</td>
              <td class="n">${money(o.commission_cents, currency)}</td>
              <td class="n">${money(o.tax_cents, currency)}</td>
              <td class="n">${o.status === 'refunded' ? 'refunded' : money(o.seller_cents, currency)}</td>
              <td>${o.payout_id ? 'yes' : 'not yet'}</td>
              <td class="n"><a href="/orders/${o.id}"><u>Details</u></a></td>
            </tr>`
          )}
        </table>`
      : html`<div class="empty">No sales yet.</div>`}
  `
  return respond(page('Orders', viewer, body))
}

/**
 * One order on a page of its own, to keep or print. The buyer sees what they
 * paid; the seller and reviewers also see how the price was divided.
 */
async function orderPage(env: Env, viewer: Viewer, id: string, notice = '', bad = false): Promise<Response> {
  const order = await env.DB.prepare(`SELECT ${ORDER_COLUMNS} WHERE purchases.id = ? AND purchases.status != 'created'`)
    .bind(id)
    .first<OrderRow>()
  const buyer = order?.user_id === viewer.id
  const seller = order?.seller_id === viewer.id
  if (!order || !(buyer || seller || viewer.admin)) return notFound(viewer)
  const currency = currencyOf(env)
  const body = html`
    <div class="box narrow">
      <h1>${buyer ? 'Receipt' : 'Sale'} ${orderNumber(order.id)}</h1>
      <p class="sub">${order.status === 'refunded' ? 'Refunded' : 'Paid'} - ${order.paid_at ? new Date(order.paid_at).toISOString().replace('T', ' ').slice(0, 16) + ' UTC' : ''}</p>
      <dl class="facts">
        <dt>Item</dt>
        <dd>${order.pack_name} - Hydracast pack, licence for one account</dd>
        <dt>Sold by</dt>
        <dd>${order.seller_name}</dd>
        <dt>Bought by</dt>
        <dd>${order.buyer_name}</dd>
        <dt>Total paid</dt>
        <dd><b>${money(order.price_cents, currency)}</b></dd>
        <dt>Paid with</dt>
        <dd>PayPal - reference ${order.paypal_order || 'not recorded'}</dd>
        <dt>Order id</dt>
        <dd><code>${order.id}</code></dd>
      </dl>
      ${seller || viewer.admin
        ? html`<h2>How the price was divided</h2>
            <table class="money">
              <tr><td>Price</td><td class="n">${money(order.price_cents, currency)}</td></tr>
              <tr><td>PayPal fee</td><td class="n">- ${money(order.fee_cents, currency)}</td></tr>
              <tr><td>Hydracast platform fee (${FEE_PERCENT}%)</td><td class="n">- ${money(order.commission_cents, currency)}</td></tr>
              <tr><td>Tax held back</td><td class="n">- ${money(order.tax_cents, currency)}</td></tr>
              <tr><td><b>Seller's earnings</b></td><td class="n"><b>${money(order.seller_cents, currency)}</b></td></tr>
              <tr><td>Paid out to the seller</td><td class="n">${order.payout_id ? 'yes' : 'not yet'}</td></tr>
            </table>`
        : ''}
      ${viewer.admin && order.status === 'paid'
        ? html`<form class="stack gap-top" method="post" action="/orders/${order.id}/refund">
            <label>Refund this sale <input name="reason" maxlength="200" placeholder="Reason - shown on the seller's statement" /></label>
            <button class="danger">Refund ${money(order.price_cents, currency)} through PayPal</button>
          </form>`
        : ''}
      <p class="hint gap-top">
        Use your browser's Print to keep a copy. Refunds are explained in the <a href="/terms"><u>Terms of Service</u></a>.
        <a href="/orders"><u>All orders</u></a>
      </p>
    </div>
  `
  return respond(page(`Order ${orderNumber(order.id)}`, viewer, body, notice ? { text: notice, bad } : undefined), bad ? 400 : 200)
}

/* -------------------------------------------------------------- payouts ---*/

/**
 * A sale can be paid out once it is HOLD_DAYS old - room for refunds and
 * disputes first - and a seller is paid once what is ready reaches
 * MIN_PAYOUT_CENTS. Money owed back from a sale refunded after it was paid
 * out comes off the next payout.
 */
const holdCutoff = (): number => Date.now() - HOLD_DAYS * 86400_000

interface Balance {
  sales: number
  /** Ready to pay: sales past the hold, less anything owed back. */
  available: number
  /** Sales still inside the hold. */
  held: number
  sent: number
}

async function sellerBalance(env: Env, sellerId: string): Promise<Balance> {
  const cutoff = holdCutoff()
  const [sales, back] = await env.DB.batch<Record<string, number>>([
    env.DB.prepare(
      `SELECT COUNT(*) AS sales,
         COALESCE(SUM(CASE WHEN payout_id IS NULL AND paid_at <= ?2 THEN seller_cents ELSE 0 END), 0) AS ready,
         COALESCE(SUM(CASE WHEN payout_id IS NULL AND paid_at > ?2 THEN seller_cents ELSE 0 END), 0) AS held,
         COALESCE(SUM(CASE WHEN payout_id IS NOT NULL THEN seller_cents ELSE 0 END), 0) AS sent
       FROM purchases WHERE seller_id = ?1 AND status = 'paid'`
    ).bind(sellerId, cutoff),
    env.DB.prepare('SELECT COALESCE(SUM(cents), 0) AS owed FROM adjustments WHERE seller_id = ? AND payout_id IS NULL').bind(sellerId)
  ])
  const row = sales.results[0] ?? {}
  return {
    sales: row.sales ?? 0,
    available: Math.max(0, (row.ready ?? 0) + (back.results[0]?.owed ?? 0)),
    held: row.held ?? 0,
    sent: row.sent ?? 0
  }
}

interface Owed {
  seller_id: string
  name: string
  paypal_email: string
  sales: number
  ready: number
  held: number
  back: number
}

/** Every seller with money waiting, ready or held, and what each could be paid now. */
const owedSellers = (env: Env): Promise<Owed[]> =>
  env.DB.prepare(
    `SELECT users.id AS seller_id, users.name, users.paypal_email,
       (SELECT COUNT(*) FROM purchases p WHERE p.seller_id = users.id AND p.status = 'paid' AND p.payout_id IS NULL) AS sales,
       (SELECT COALESCE(SUM(seller_cents), 0) FROM purchases p WHERE p.seller_id = users.id AND p.status = 'paid' AND p.payout_id IS NULL AND p.paid_at <= ?1) AS ready,
       (SELECT COALESCE(SUM(seller_cents), 0) FROM purchases p WHERE p.seller_id = users.id AND p.status = 'paid' AND p.payout_id IS NULL AND p.paid_at > ?1) AS held,
       (SELECT COALESCE(SUM(cents), 0) FROM adjustments a WHERE a.seller_id = users.id AND a.payout_id IS NULL) AS back
     FROM users
     WHERE EXISTS (SELECT 1 FROM purchases p WHERE p.seller_id = users.id AND p.status = 'paid' AND p.payout_id IS NULL)
        OR EXISTS (SELECT 1 FROM adjustments a WHERE a.seller_id = users.id AND a.payout_id IS NULL)
     ORDER BY ready DESC`
  )
    .bind(holdCutoff())
    .all<Owed>()
    .then((r) => r.results)

async function payoutsSection(env: Env): Promise<Safe> {
  const sellers = await owedSellers(env)
  const totals = await env.DB.prepare(
    `SELECT COALESCE(SUM(price_cents), 0) AS gross, COALESCE(SUM(fee_cents), 0) AS fees,
            COALESCE(SUM(commission_cents), 0) AS commission, COALESCE(SUM(tax_cents), 0) AS tax
     FROM purchases WHERE status = 'paid'`
  ).first<{ gross: number; fees: number; commission: number; tax: number }>()
  const currency = currencyOf(env)
  return html`
    <h2>Sales and payouts</h2>
    <p class="hint">
      All sales so far: ${money(totals?.gross ?? 0, currency)} taken, ${money(totals?.fees ?? 0, currency)} in PayPal
      fees, ${money(totals?.commission ?? 0, currency)} kept as the ${FEE_PERCENT}% platform fee,
      ${money(totals?.tax ?? 0, currency)} tax held back. A sale can be paid out ${HOLD_DAYS} days after it was made,
      once a seller has at least ${money(MIN_PAYOUT_CENTS, currency)} ready. The Creator and Seller Terms promise a
      payout at least once a month.
    </p>
    ${sellers.length
      ? html`<table class="money">
          <tr><th>Seller</th><th>PayPal</th><th class="n">Unpaid sales</th><th class="n">Held</th><th class="n">Owed back</th><th class="n">Ready</th><th></th></tr>
          ${sellers.map((seller) => {
            const ready = Math.max(0, seller.ready + seller.back)
            const payable = !!seller.paypal_email && ready >= MIN_PAYOUT_CENTS
            return html`<tr>
              <td>${seller.name}</td>
              <td>${seller.paypal_email || 'not set'}</td>
              <td class="n">${seller.sales}</td>
              <td class="n">${money(seller.held, currency)}</td>
              <td class="n">${money(-seller.back, currency)}</td>
              <td class="n">${money(ready, currency)}</td>
              <td class="n">
                <form method="post" action="/admin/payouts/${seller.seller_id}">
                  <button class="primary" ${payable ? '' : 'disabled'}>Pay</button>
                </form>
              </td>
            </tr>`
          })}
        </table>`
      : html`<div class="empty">Nobody is owed anything.</div>`}
  `
}

async function payOut(env: Env, viewer: Viewer, sellerId: string): Promise<Response> {
  const seller = (await owedSellers(env)).find((s) => s.seller_id === sellerId)
  if (!seller) return adminPage(env, viewer, 'That seller is not owed anything.')
  if (!seller.paypal_email) return adminPage(env, viewer, `${seller.name} has not set a PayPal address.`)
  if (seller.ready + seller.back < MIN_PAYOUT_CENTS) {
    return adminPage(env, viewer, `${seller.name} has less than ${money(MIN_PAYOUT_CENTS, currencyOf(env))} ready to be paid.`)
  }

  // The sales past the hold, and anything owed back, are claimed for this
  // payout before any money moves, so pressing Pay twice finds nothing left.
  const payout = crypto.randomUUID()
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE purchases SET payout_id = ? WHERE seller_id = ? AND status = 'paid' AND payout_id IS NULL AND paid_at <= ?"
    ).bind(payout, sellerId, holdCutoff()),
    env.DB.prepare('UPDATE adjustments SET payout_id = ? WHERE seller_id = ? AND payout_id IS NULL').bind(payout, sellerId)
  ])
  const [sales, back] = await env.DB.batch<{ total: number }>([
    env.DB.prepare('SELECT COALESCE(SUM(seller_cents), 0) AS total FROM purchases WHERE payout_id = ?').bind(payout),
    env.DB.prepare('SELECT COALESCE(SUM(cents), 0) AS total FROM adjustments WHERE payout_id = ?').bind(payout)
  ])
  const amount = (sales.results[0]?.total ?? 0) + (back.results[0]?.total ?? 0)
  const release = (): Promise<unknown> =>
    env.DB.batch([
      env.DB.prepare('UPDATE purchases SET payout_id = NULL WHERE payout_id = ?').bind(payout),
      env.DB.prepare('UPDATE adjustments SET payout_id = NULL WHERE payout_id = ?').bind(payout)
    ])
  if (amount < MIN_PAYOUT_CENTS) {
    await release()
    return adminPage(env, viewer, `${seller.name} has less than ${money(MIN_PAYOUT_CENTS, currencyOf(env))} ready to be paid.`)
  }

  const record = (status: string, batch: string): Promise<unknown> =>
    env.DB.prepare(
      'INSERT INTO payouts (id, seller_id, amount_cents, paypal_email, paypal_batch, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    )
      .bind(payout, sellerId, amount, seller.paypal_email, batch, status, Date.now())
      .run()
  try {
    const batch = await sendPayout(env, payout, seller.paypal_email, amount)
    await record('sent', batch)
    return adminPage(env, viewer, `${money(amount, currencyOf(env))} sent to ${seller.name}.`)
  } catch (err) {
    // Nothing left PayPal, so the sales go back to being owed.
    await release()
    await record('failed', '')
    return adminPage(env, viewer, `The payout to ${seller.name} failed: ${(err as Error).message}`)
  }
}

/**
 * Refunds a sale through PayPal. The buyer loses the pack; the seller's share
 * is not paid - or, if it already was, is taken from their next payout.
 */
async function refundSale(request: Request, env: Env, viewer: Viewer, id: string): Promise<Response> {
  const purchase = await env.DB.prepare('SELECT * FROM purchases WHERE id = ?').bind(id).first<{
    id: string
    seller_id: string
    status: string
    paypal_capture: string
    price_cents: number
    seller_cents: number
    payout_id: string | null
  }>()
  if (!purchase) return notFound(viewer)
  if (purchase.status !== 'paid') return orderPage(env, viewer, id, 'This sale is not a completed payment, so there is nothing to refund.', true)
  if (!purchase.paypal_capture) {
    return orderPage(env, viewer, id, 'This sale was made before refunds were recorded here - refund it from the PayPal dashboard, then mark it there.', true)
  }
  const reason = String((await request.formData()).get('reason') ?? '').trim().slice(0, 200) || 'Refunded'
  const refused = await refundCapture(env, purchase.paypal_capture, purchase.id, reason)
  if (refused) return orderPage(env, viewer, id, `PayPal did not refund it: ${refused}`, true)
  const statements = [
    env.DB.prepare("UPDATE purchases SET status = 'refunded', refunded_at = ? WHERE id = ? AND status = 'paid'").bind(Date.now(), id)
  ]
  if (purchase.payout_id && purchase.seller_cents > 0) {
    statements.push(
      env.DB.prepare('INSERT INTO adjustments (id, seller_id, cents, purchase_id, reason, created_at) VALUES (?, ?, ?, ?, ?, ?)').bind(
        crypto.randomUUID(),
        purchase.seller_id,
        -purchase.seller_cents,
        purchase.id,
        `Refund of ${orderNumber(purchase.id)}: ${reason}`,
        Date.now()
      )
    )
  }
  await env.DB.batch(statements)
  return orderPage(env, viewer, id, `Refunded ${money(purchase.price_cents, currencyOf(env))}. The pack has left the buyer's library.`)
}


/* -------------------------------------------------------- linking the app ---*/

async function linkPage(env: Env, viewer: Viewer, code: string, error = ''): Promise<Response> {
  const link = code ? await findLink(env, code) : null
  const body = link
    ? html`
        <h1>Sign Hydracast in?</h1>
        <p class="sub">
          A copy of Hydracast on <b>${link.device_name}</b> is asking to use your account,
          <b>${viewer.name}</b>. Only continue if that is you and the code matches what it shows.
        </p>
        <p class="code">${link.code}</p>
        <form class="stack gap-top" method="post" action="/link">
          <input type="hidden" name="code" value="${link.code}" />
          <button class="primary">Yes, sign it in</button>
          <a class="btn" href="/account">No, cancel</a>
          <span class="hint">
            That PC gets a key of its own for your account - never your password - kept encrypted on it. You can sign
            it out from your account page at any time. Use of Hydracast on it is covered by the
            <a href="/terms"><u>Terms of Service</u></a> you accepted. <a href="/help/accounts"><u>How this works</u></a>.
          </span>
        </form>
      `
    : html`
        <h1>Sign Hydracast in</h1>
        <p class="sub">Type the code Hydracast is showing under <b>Account</b>.</p>
        <form class="stack" method="get" action="/link">
          <label>Code <input name="code" required maxlength="12" autocomplete="off" value="${code}" /></label>
          <button class="primary">Continue</button>
        </form>
      `
  const notice = error || (code && !link ? 'That code is not waiting - it may have run out. Start the sign-in again in Hydracast.' : '')
  return respond(page('Sign Hydracast in', viewer, body, notice ? { text: notice, bad: true } : undefined), notice ? 400 : 200)
}

async function confirmLink(request: Request, env: Env, viewer: Viewer): Promise<Response> {
  const code = String((await request.formData()).get('code') ?? '')
  const link = await findLink(env, code)
  if (!link) return linkPage(env, viewer, code)
  const refused = await approveLink(env, viewer.id, link)
  if (refused) return accountPage(env, viewer, refused, true)
  const body = html`
    <h1>Hydracast is signed in</h1>
    <p class="sub">Go back to Hydracast on <b>${link.device_name}</b> - it will finish by itself in a moment.</p>
    <a class="btn" href="/library">Your library</a>
  `
  return respond(page('Signed in', viewer, body))
}

/* --------------------------------------------------------------- router ---*/

/**
 * Stands in for the bucket while the site runs without one. Everything reads
 * as "not there" and nothing can be stored, so pages still open and publishing
 * says why it cannot be done rather than failing.
 */
const NO_STORAGE = {
  get: async () => null,
  put: async () => {
    throw new Error('File storage is not available yet')
  },
  delete: async () => undefined,
  list: async () => ({ objects: [], truncated: false, delimitedPrefixes: [] })
} as unknown as R2Bucket

export default {
  async fetch(request: Request, bound: Env, ctx: ExecutionContext): Promise<Response> {
    const response = await route(request, bound, ctx)
    // Over HTTPS, browsers are told never to use anything else for this site.
    if (new URL(request.url).protocol !== 'https:') return response
    const secured = new Response(response.body, response)
    secured.headers.set('strict-transport-security', 'max-age=31536000; includeSubDomains')
    if (!secured.headers.has('x-content-type-options')) secured.headers.set('x-content-type-options', 'nosniff')
    return secured
  },

  /** The timer: goes back over one older pack, and carries on screening what is waiting. */
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext): Promise<void> {
    ctx.waitUntil(
      (async () => {
        await screenOlder(env)
        await runScreening(env, SCREEN_STORE, SCREEN_MS)
      })()
    )
  }
}

async function route(request: Request, bound: Env, ctx: ExecutionContext): Promise<Response> {
  {
    const env: Env = bound.PACKS ? bound : { ...bound, PACKS: NO_STORAGE }
    const url = new URL(request.url)
    const path = url.pathname.replace(/\/+$/, '') || '/'
    const method = request.method

    const iconFile = ICON_FILES[path]
    if (iconFile && method === 'GET') {
      return new Response(iconFile.body, { headers: { 'content-type': iconFile.type, 'cache-control': 'public, max-age=604800' } })
    }
    if (path === '/style.css') {
      return new Response(STYLE, { headers: { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'public, max-age=3600' } })
    }
    if (path === '/api/packs' && method === 'GET') return apiPacks(request, env)
    // The app signs its requests with a token of its own, not the site's cookie.
    if (path.startsWith('/api/app/')) return appApi(request, env, path)
    if (path === '/download' && method === 'GET') return installer(env)
    if (path === '/download/portable' && method === 'GET') return installer(env, true)
    if (path.startsWith('/updates/') && method === 'GET') return updateFile(env, path.slice(9))

    const viewer = await currentViewer(request, env)
    const signInFirst = (): Response => redirect(`/signin?next=${encodeURIComponent(path)}`)

    // The legal pages are for everyone, signed in or not, agreed or not.
    if (method === 'GET') {
      const doc = Object.values(DOCS).find((d) => d.path === path)
      if (doc) return legalPage(viewer, doc)
      if (path === '/help/accounts') return helpPage(viewer)
      if (path === '/legal') return legalIndex(env, viewer)
    }
    // Someone signed in who has not accepted the current terms can do nothing
    // else until they have - whether the account is new or the terms changed.
    if (viewer && !viewer.agreed && path !== '/signout') {
      if (method === 'POST' && path === '/agree') {
        if (!sameOrigin(request)) return new Response('This form was not sent from the site.', { status: 403 })
        return agree(request, env, viewer)
      }
      const next = safeNext(path === '/agree' ? url.searchParams.get('next') : `${path}${url.search}`)
      return path === '/agree' && method === 'GET' ? agreePage(env, viewer, next) : redirect(`/agree?next=${encodeURIComponent(next)}`)
    }

    if (method === 'GET') {
      if (path === '/agree') return redirect(safeNext(url.searchParams.get('next')))
      const record = /^\/account\/agreements\/([0-9a-f-]{36})$/.exec(path)
      if (record) return viewer ? receiptPage(env, viewer, record[1]) : signInFirst()
      if (path === '/') return landing(env, viewer)
      if (path === '/packs') return browse(request, env, viewer)
      if (path === '/orders') return viewer ? ordersPage(env, viewer) : signInFirst()
      const receipt = /^\/orders\/([0-9a-f-]{36})$/.exec(path)
      if (receipt) return viewer ? orderPage(env, viewer, receipt[1]) : signInFirst()
      if (path === '/library') return viewer ? libraryPage(env, viewer, url.searchParams.get('bought')) : signInFirst()
      if (path === '/link') {
        const code = url.searchParams.get('code') ?? ''
        return viewer ? linkPage(env, viewer, code) : redirect(`/signin?next=${encodeURIComponent(`/link?code=${code}`)}`)
      }
      const settle = /^\/purchases\/([0-9a-f-]{36})\/(return|cancel)$/.exec(path)
      if (settle) return viewer ? finishPurchase(request, env, viewer, settle[1], settle[2] === 'return') : signInFirst()
      if (path === '/signin') {
        return viewer ? redirect('/account') : signInPage(env, null, '', safeNext(url.searchParams.get('next')))
      }
      if (path === '/upload') return viewer ? uploadPage(env, viewer) : signInFirst()
      if (path === '/account') return viewer ? accountPage(env, viewer) : signInFirst()
      if (path === '/admin') return !viewer ? signInFirst() : viewer.admin ? adminPage(env, viewer) : forbidden(viewer)

      const auth = /^\/auth\/(twitch|google|kick)(\/callback)?$/.exec(path)
      if (auth) {
        const name = auth[1] as ProviderName
        if (!enabledProviders(env).includes(name)) return notFound(viewer)
        return auth[2]
          ? oauthCallback(request, env, viewer, name)
          : beginOAuth(request, env, name, safeNext(url.searchParams.get('next')))
      }

      const art = /^\/packs\/([0-9a-f-]{36})\/graphics(?:\/(\d{1,3}))?$/.exec(path)
      if (art) return packGraphics(env, viewer, art[1], art[2], ctx)
      const reporting = /^\/packs\/([0-9a-f-]{36})\/report$/.exec(path)
      if (reporting) {
        const row = await getPack(env, reporting[1])
        return row && row.status === 'approved' ? reportPage(viewer, row) : notFound(viewer)
      }
      const pack = /^\/packs\/([0-9a-f-]{36})(\/download|\/preview|\/video)?$/.exec(path)
      if (pack) {
        if (pack[2] === '/download') return download(env, viewer, pack[1], ctx)
        if (pack[2] === '/preview') return previewImage(env, viewer, pack[1])
        if (pack[2] === '/video') return previewVideo(request, env, viewer, pack[1])
        const row = await getPack(env, pack[1])
        // A pack taken off sale is still there for the accounts that bought it.
        if (!row || !(maySee(row, viewer) || (viewer && (await owns(env, viewer.id, row))))) return notFound(viewer)
        return packPage(env, row, viewer, url.searchParams.has('sent') ? 'Sent for review. It will be listed once it has been approved.' : undefined)
      }

      const user = /^\/u\/([0-9a-f-]{36})$/.exec(path)
      if (user) return profile(env, viewer, user[1])
      return notFound(viewer)
    }

    if (method === 'POST') {
      if (!sameOrigin(request)) return new Response('This form was not sent from the site.', { status: 403 })
      if (path === '/signin') return signIn(request, env)
      if (path === '/signup') return signUp(request, env)
      if (path === '/signout') return redirect('/', [['set-cookie', await endSession(request, env)]])
      // Anyone may report a pack, signed in or not.
      const report = /^\/packs\/([0-9a-f-]{36})\/report$/.exec(path)
      if (report) return submitReport(request, env, viewer, report[1])
      if (!viewer) return signInFirst()

      if (path === '/upload') return upload(request, env, viewer, ctx)
      if (path === '/account') {
        const name = cleanName(String((await request.formData()).get('name') ?? ''), '')
        if (!name) return accountPage(env, viewer, 'Choose a name to show on your packs.', true)
        await env.DB.prepare('UPDATE users SET name = ? WHERE id = ?').bind(name, viewer.id).run()
        return accountPage(env, { ...viewer, name }, 'Name saved.')
      }
      if (path === '/account/paypal') {
        const form = await request.formData()
        const paypal = normaliseEmail(String(form.get('paypal') ?? ''))
        if (paypal && !validEmail(paypal)) return accountPage(env, viewer, 'That does not look like a PayPal address.', true)
        // Being paid is for adults who have accepted the creator terms, and says so on the record.
        if (paypal && (await creatorAgreement(env, viewer.id))?.age !== 'adult') {
          if (form.get('adult') !== 'yes') {
            return accountPage(env, viewer, `To be paid, confirm that you are ${SELLER_AGE} or older and accept the Creator and Seller Terms.`, true)
          }
          await recordAgreement(request, env, viewer.id, ['creator'], 'payouts', { age: 'adult' })
        }
        await env.DB.prepare('UPDATE users SET paypal_email = ? WHERE id = ?').bind(paypal, viewer.id).run()
        return accountPage(env, viewer, paypal ? 'PayPal address saved.' : 'PayPal address removed.')
      }
      if (path === '/account/devices') {
        const device = String((await request.formData()).get('device') ?? '')
        await env.DB.prepare('DELETE FROM app_tokens WHERE user_id = ? AND device_id = ?').bind(viewer.id, device).run()
        return accountPage(env, viewer, 'That PC was signed out.')
      }
      if (path === '/link') return confirmLink(request, env, viewer)
      const keep = /^\/packs\/([0-9a-f-]{36})\/(save|unsave)$/.exec(path)
      if (keep) return saveToLibrary(env, viewer, keep[1], keep[2] === 'save')
      const buy = /^\/packs\/([0-9a-f-]{36})\/buy$/.exec(path)
      if (buy) return startPurchase(request, env, viewer, buy[1])
      const pay = /^\/admin\/payouts\/([0-9a-f-]{36})$/.exec(path)
      if (pay) return viewer.admin ? payOut(env, viewer, pay[1]) : forbidden(viewer)
      const refund = /^\/orders\/([0-9a-f-]{36})\/refund$/.exec(path)
      if (refund) return viewer.admin ? refundSale(request, env, viewer, refund[1]) : forbidden(viewer)
      const handled = /^\/admin\/reports\/([0-9a-f-]{36})$/.exec(path)
      if (handled) return viewer.admin ? handleReport(request, env, viewer, handled[1]) : forbidden(viewer)
      const remove = /^\/packs\/([0-9a-f-]{36})\/delete$/.exec(path)
      if (remove) return removePack(env, viewer, remove[1])
      const clip = /^\/packs\/([0-9a-f-]{36})\/video$/.exec(path)
      if (clip) return changeVideo(request, env, viewer, clip[1])
      const decide = /^\/admin\/packs\/([0-9a-f-]{36})$/.exec(path)
      if (decide) return viewer.admin ? review(request, env, viewer, decide[1]) : forbidden(viewer)
      return notFound(viewer)
    }

    return new Response('Method not allowed', { status: 405 })
  }
}
