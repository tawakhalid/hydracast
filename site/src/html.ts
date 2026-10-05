/**
 * Pages are built as strings on the server. There is no script on the site at
 * all - every action is a link or a form - which is what lets the content
 * policy below forbid scripts outright, and with them the usual way a pack
 * description becomes an attack on whoever reads it. Everything that moves or
 * reacts is CSS.
 */

import { DONATE_URL } from '../../src/shared/site'

/** Text that has already been made safe to put in a page. */
export class Safe {
  constructor(readonly value: string) {}
  toString(): string {
    return this.value
  }
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

export function escape(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ESCAPES[c])
}

/** Everything interpolated is escaped unless it is already `Safe`. */
export function html(strings: TemplateStringsArray, ...values: unknown[]): Safe {
  let out = strings[0]
  values.forEach((value, i) => {
    const parts = Array.isArray(value) ? value : [value]
    for (const part of parts) {
      if (part instanceof Safe) out += part.value
      else if (part !== null && part !== undefined && part !== false) out += escape(part)
    }
    out += strings[i + 1]
  })
  return new Safe(out)
}

/* ---------------------------------------------------------------- icons ---*/

/** Line icons on a 24-unit grid, drawn with the current text colour. */
const ICONS = {
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  layers: '<path d="M12 2 2 7l10 5 10-5-10-5Z"/><path d="m2 17 10 5 10-5"/><path d="m2 12 10 5 10-5"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  shuffle:
    '<path d="M2 18h1.4c1.3 0 2.5-.6 3.3-1.7l6.1-8.6c.7-1.1 2-1.7 3.3-1.7H22"/><path d="m18 2 4 4-4 4"/><path d="M2 6h1.9c1.5 0 2.9.9 3.6 2.2"/><path d="M22 18h-5.9c-1.3 0-2.6-.7-3.3-1.8l-.5-.8"/><path d="m18 14 4 4-4 4"/>',
  monitor: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>',
  sparkles: '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15Z"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m17 8-5-5-5 5"/><path d="M12 3v12"/>',
  library: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2Z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  play: '<path d="M6 4l14 8-14 8V4Z"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  zap: '<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8Z"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="m9 12 2 2 4-4"/>',
  expand: '<path d="M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M3 16v3a2 2 0 0 0 2 2h3M16 21h3a2 2 0 0 0 2-2v-3"/>',
  broadcast:
    '<circle cx="12" cy="12" r="2"/><path d="M16.24 7.76a6 6 0 0 1 0 8.49M7.76 16.24a6 6 0 0 1 0-8.49M19.07 4.93a10 10 0 0 1 0 14.14M4.93 19.07a10 10 0 0 1 0-14.14"/>',
  cloud: '<path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/>',
  arrow: '<path d="M5 12h14M12 5l7 7-7 7"/>',
  left: '<path d="m15 18-6-6 6-6"/>',
  right: '<path d="m9 18 6-6-6-6"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.35-4.35"/>',
  trending: '<path d="m22 7-8.5 8.5-5-5L2 17"/><path d="M16 7h6v6"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  gift: '<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M12 8v13M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7M7.5 8a2.5 2.5 0 0 1 0-5C10 3 12 8 12 8s2-5 4.5-5a2.5 2.5 0 0 1 0 5"/>',
  tag: '<path d="M12.6 2.6A2 2 0 0 0 11.2 2H4a2 2 0 0 0-2 2v7.2a2 2 0 0 0 .6 1.4l8.7 8.7a2.4 2.4 0 0 0 3.4 0l6.6-6.6a2.4 2.4 0 0 0 0-3.4Z"/><circle cx="7.5" cy="7.5" r="1.5"/>',
  sound: '<path d="M11 5 6 9H2v6h4l5 4V5Z"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07M19.07 4.93a10 10 0 0 1 0 14.14"/>',
  key: '<circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6M15.5 7.5l3 3L22 7l-3-3"/>',
  globe: '<circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10Z"/>',
  smile: '<circle cx="12" cy="12" r="10"/><path d="M8 14s1.5 2 4 2 4-2 4-2"/><path d="M9 9h.01M15 9h.01"/>',
  sticker: '<path d="M15.5 3H5a2 2 0 0 0-2 2v14c0 1.1.9 2 2 2h14a2 2 0 0 0 2-2V8.5L15.5 3Z"/><path d="M15 3v4a2 2 0 0 0 2 2h4"/><path d="M8 13s1.2 2 4 2 4-2 4-2"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>',
  panel: '<rect x="3" y="3" width="18" height="7" rx="1.5"/><rect x="3" y="14" width="18" height="7" rx="1.5"/>',
  heart: '<path d="M19 14c1.5-1.5 3-3.2 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.8 0-3 .5-4.5 2-1.5-1.5-2.7-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4 3 5.5l7 7Z"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/>'
} as const

export type IconName = keyof typeof ICONS

export const icon = (name: IconName, size = 18): Safe =>
  new Safe(
    `<svg class="i" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`
  )

/* ---------------------------------------------------------------- pages ---*/

export interface Viewer {
  id: string
  name: string
  avatar: string
  admin: boolean
  /** Has accepted the current Terms, Guidelines and Privacy Policy. */
  agreed: boolean
}

export interface PageOptions {
  /** A full-width band between the header and the page, such as the category bar. */
  strip?: Safe
  /** What search engines and link previews say about the page. */
  description?: string
}

const DESCRIPTION =
  'Hydracast is a free multistreaming studio for Windows: scenes, alerts and chat, sent to Twitch, YouTube, Kick and more at once. Browse overlay, alert and transition packs made by streamers.'

export function page(
  title: string,
  viewer: Viewer | null,
  body: Safe,
  notice?: { text: string; bad?: boolean },
  options: PageOptions = {}
): Safe {
  return html`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${title} - Hydracast</title>
    <meta name="description" content="${options.description ?? DESCRIPTION}" />
    <meta name="theme-color" content="#090b14" />
    <link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48" />
    <link rel="icon" type="image/png" sizes="192x192" href="/icon-192.png" />
    <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
    <link rel="stylesheet" href="/style.css?v=${STYLE_VERSION}" />
  </head>
  <body>
    <header class="top">
      <a class="brand" href="/"><img src="/logo.png" width="32" height="32" alt="" /><span>Hydracast</span></a>
      <nav class="primary">
        <a href="/packs">${icon('grid', 16)} Packs</a>
        <a href="/upload">${icon('upload', 16)} Publish</a>
        ${viewer ? html`<a href="/library">${icon('library', 16)} Library</a><a href="/orders">Orders</a>` : ''}
        ${viewer?.admin ? html`<a href="/admin">${icon('shield', 16)} Review</a>` : ''}
      </nav>
      <form class="search" action="/packs" method="get" role="search">
        ${icon('search', 16)}
        <input name="q" type="search" placeholder="Search overlays, alerts, transitions" aria-label="Search packs" />
      </form>
      <div class="end">
        ${viewer
          ? html`<a class="who" href="/account" title="Your account">
              ${viewer.avatar ? html`<img src="${viewer.avatar}" alt="" />` : html`<span class="initial">${viewer.name.slice(0, 1).toUpperCase()}</span>`}
              <span>${viewer.name}</span>
            </a>`
          : html`<a class="btn ghost" href="/signin">Sign in</a>`}
        <a class="btn primary small" href="/download" title="Download Hydracast for Windows">${icon('download', 16)}<span class="label">Get Hydracast</span></a>
      </div>
    </header>
    ${options.strip ?? ''}
    <main>
      ${notice ? html`<div class="notice ${notice.bad ? 'bad' : ''}">${icon(notice.bad ? 'zap' : 'check', 16)} <span>${notice.text}</span></div>` : ''}
      ${body}
    </main>
    <footer>
      <div class="foot">
        <div class="about">
          <a class="brand" href="/"><img src="/logo.png" width="28" height="28" alt="" /><span>Hydracast</span></a>
          <p>From the community, to the community. A free studio for Windows, and a library of packs made and checked by the streamers who use it.</p>
          ${DONATE_URL
            ? html`<p>Hydracast is free. If it helps you, you can <a href="${DONATE_URL}" target="_blank" rel="noopener">support the developer</a> - optional, and appreciated.</p>`
            : ''}
        </div>
        <div>
          <b>Hydracast</b>
          <a href="/download">Download for Windows</a>
          <a href="/download/portable">Portable version</a>
          <a href="/signin">Your account</a>
        </div>
        <div>
          <b>Packs</b>
          <a href="/packs">Browse everything</a>
          <a href="/packs?price=free">Free packs</a>
          <a href="/packs?sort=popular">Most downloaded</a>
        </div>
        <div>
          <b>Creators</b>
          <a href="/upload">Publish a pack</a>
          <a href="/account">Your packs</a>
          <a href="/orders">Sales and orders</a>
        </div>
        <div>
          <b>Trust</b>
          <a href="/terms">Terms of Service</a>
          <a href="/guidelines">Community Guidelines</a>
          <a href="/privacy">Privacy Policy</a>
          <a href="/creator-terms">Creator and Seller Terms</a>
          <a href="/help/accounts">How accounts work</a>
        </div>
      </div>
      <p class="small">Packs are made by their creators in the community, not by Hydracast. Every pack is looked at by a person before it is listed.</p>
    </footer>
  </body>
</html>`
}

export function respond(content: Safe, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(content.value, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      // No scripts, no frames, forms only to ourselves. Avatars come from the
      // sign-in providers, hence images from any https origin. Preview videos
      // are only ever our own.
      'content-security-policy':
        "default-src 'none'; img-src 'self' https: data:; media-src 'self'; style-src 'self'; form-action 'self' https://www.paypal.com https://www.sandbox.paypal.com; base-uri 'none'; frame-ancestors 'none'",
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'same-origin',
      'cache-control': 'no-store',
      // No camera, microphone, location or payment APIs, and no window opened
      // from elsewhere can reach into this one.
      'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()',
      'cross-origin-opener-policy': 'same-origin',
      ...headers
    }
  })
}

export function redirect(to: string, headers: [string, string][] = []): Response {
  const out = new Headers({ location: to, 'cache-control': 'no-store' })
  for (const [name, value] of headers) out.append(name, value)
  return new Response(null, { status: 303, headers: out })
}

export const megabytes = (bytes: number): string =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`

/** 1234 as "1.2k", for counts on cards. */
export const count = (n: number): string => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n))

export const STYLE = `
:root {
  --bg: #090b14; --bg-2: #0d1020; --panel: #121627; --panel-2: #191e33; --panel-3: #222842;
  --stroke: rgba(255,255,255,.08); --stroke-2: rgba(255,255,255,.16);
  --text: #f1f3fc; --dim: #a7aecb; --faint: #6f7798;
  --violet: #9b6bff; --blue: #4f7cff; --teal: #14e3a5;
  --accent: #8b6cff; --brand: linear-gradient(120deg, #9b6bff 0%, #5a6cff 48%, #14d9a8 100%);
  --ok: #2fe0a0; --warn: #fbbf24; --bad: #ff5c7a;
  --radius: 16px; --shadow: 0 18px 50px -18px rgba(0,0,0,.7);
}
* { box-sizing: border-box; }
html { scroll-behavior: smooth; }
body { margin: 0; background: var(--bg); color: var(--text); font: 15px/1.55 "Segoe UI Variable Text", "Segoe UI", system-ui, -apple-system, sans-serif; -webkit-font-smoothing: antialiased; }
body::before { content: ""; position: fixed; inset: 0; z-index: -1; pointer-events: none;
  background: radial-gradient(900px 500px at 12% -8%, rgba(155,107,255,.20), transparent 60%),
              radial-gradient(800px 480px at 95% 0%, rgba(20,227,165,.10), transparent 60%),
              radial-gradient(1000px 600px at 50% 120%, rgba(79,124,255,.10), transparent 60%); }
a { color: inherit; text-decoration: none; }
img { max-width: 100%; }
.i { flex-shrink: 0; vertical-align: -3px; }
::selection { background: rgba(139,108,255,.45); }

/* header */
.top { display: flex; align-items: center; gap: 22px; padding: 12px 28px; position: sticky; top: 0; z-index: 10;
  background: rgba(9,11,20,.82); backdrop-filter: blur(18px) saturate(1.4); border-bottom: 1px solid var(--stroke); }
.brand { display: inline-flex; align-items: center; gap: 10px; font-weight: 800; font-size: 19px; letter-spacing: -.02em; }
.brand img { border-radius: 9px; box-shadow: 0 4px 18px -4px rgba(139,108,255,.7); }
nav.primary { display: flex; gap: 4px; }
nav.primary a { display: inline-flex; align-items: center; gap: 7px; padding: 8px 12px; border-radius: 10px; color: var(--dim); font-weight: 600; font-size: 14px; }
nav.primary a:hover { color: var(--text); background: rgba(255,255,255,.05); }
.search { flex: 1; max-width: 440px; margin-left: auto; position: relative; }
.search .i { position: absolute; left: 13px; top: 50%; transform: translateY(-50%); color: var(--faint); }
.search input { padding-left: 38px; border-radius: 12px; background: rgba(255,255,255,.04); }
.end { display: flex; align-items: center; gap: 10px; }
.who { display: inline-flex; align-items: center; gap: 9px; padding: 4px 12px 4px 4px; border-radius: 30px; border: 1px solid var(--stroke); background: rgba(255,255,255,.03); font-weight: 600; font-size: 14px; max-width: 200px; }
.who span:last-child { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.who:hover { border-color: var(--stroke-2); }
.who img, .initial, .avatar { width: 28px; height: 28px; border-radius: 50%; object-fit: cover; flex-shrink: 0; }
.initial { display: grid; place-items: center; background: var(--brand); color: #fff; font-weight: 800; font-size: 13px; }

/* category bar */
.cats { border-bottom: 1px solid var(--stroke); background: rgba(13,16,32,.6); }
.cats .inner { max-width: 1280px; margin: 0 auto; padding: 10px 28px; display: flex; gap: 8px; overflow-x: auto; scrollbar-width: none; }
.cats .inner::-webkit-scrollbar { display: none; }
.cat { display: inline-flex; align-items: center; gap: 8px; padding: 9px 16px; border-radius: 12px; white-space: nowrap; font-weight: 600; font-size: 14px; color: var(--dim);
  border: 1px solid var(--stroke); background: var(--panel); transition: all .15s ease; }
.cat:hover { color: var(--text); border-color: var(--stroke-2); }
.cat.on { color: #fff; background: linear-gradient(var(--panel-2), var(--panel-2)) padding-box, var(--brand) border-box; border-color: transparent; box-shadow: 0 6px 22px -10px rgba(139,108,255,.8); }
.cat .n { color: var(--faint); font-size: 12px; font-weight: 700; }
.cats .sep { flex-shrink: 0; width: 1px; margin: 6px 4px; background: var(--stroke-2); }

/* forms and buttons */
input, select, textarea { width: 100%; padding: 11px 13px; border-radius: 11px; border: 1px solid var(--stroke); background: rgba(0,0,0,.28); color: var(--text); font: inherit; }
input:focus, select:focus, textarea:focus { outline: none; border-color: var(--accent); box-shadow: 0 0 0 3px rgba(139,108,255,.2); }
input[type=file] { padding: 9px; }
input::placeholder { color: var(--faint); }
.btn, button { display: inline-flex; align-items: center; justify-content: center; gap: 8px; padding: 10px 18px; border-radius: 12px; border: 1px solid var(--stroke-2);
  background: var(--panel-2); color: var(--text); font: inherit; font-weight: 650; cursor: pointer; transition: transform .12s ease, box-shadow .15s ease, border-color .15s ease, background .15s ease; white-space: nowrap; }
.btn:hover, button:hover { border-color: rgba(255,255,255,.3); background: var(--panel-3); }
.btn:active, button:active { transform: translateY(1px); }
.btn.primary, button.primary { border: 0; background: var(--brand); color: #fff; box-shadow: 0 10px 30px -12px rgba(110,108,255,.9); text-shadow: 0 1px 2px rgba(0,0,0,.25); }
.btn.primary:hover, button.primary:hover { box-shadow: 0 14px 36px -10px rgba(110,108,255,1); filter: brightness(1.08); }
.btn.ghost { background: transparent; }
.btn.small { padding: 8px 14px; font-size: 14px; }
.btn.big { padding: 15px 26px; font-size: 16px; border-radius: 14px; }
.btn.wide, button.wide { width: 100%; }
button.danger { color: var(--bad); }
button.link { padding: 0; border: 0; background: none; color: var(--dim); font-weight: 600; box-shadow: none; }

/* layout */
main { max-width: 1280px; margin: 0 auto; padding: 30px 28px 60px; min-height: 70vh; }
h1 { font-size: 30px; line-height: 1.15; margin: 0 0 8px; letter-spacing: -.025em; font-weight: 800; }
h2 { font-size: 21px; margin: 44px 0 16px; letter-spacing: -.015em; font-weight: 800; }
.sub { color: var(--dim); margin: 0 0 24px; max-width: 760px; }
.notice { display: flex; align-items: center; gap: 10px; padding: 12px 16px; margin-bottom: 22px; border-radius: 12px; background: rgba(47,224,160,.1); border: 1px solid rgba(47,224,160,.35); }
.notice .i { color: var(--ok); }
.notice.bad { background: rgba(255,92,122,.1); border-color: rgba(255,92,122,.4); }
.notice.bad .i { color: var(--bad); }
.empty { padding: 64px 20px; text-align: center; color: var(--faint); border: 1px dashed var(--stroke-2); border-radius: var(--radius); background: rgba(255,255,255,.015); }
.empty a { color: var(--text); }
.box { padding: 20px; border-radius: var(--radius); background: var(--panel); border: 1px solid var(--stroke); }
.box + .box { margin-top: 16px; }
.split { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 20px; align-items: start; }
.split + .split { margin-top: 20px; }
.split > .box { margin-top: 0; }
.spacer { flex: 1; }
.gap-top { margin-top: 14px; }
h2.flush { margin: 0; }
.narrow { max-width: 640px; }
code { background: rgba(255,255,255,.07); padding: 2px 7px; border-radius: 6px; font-size: 13px; }
.hint { color: var(--faint); font-size: 13px; font-weight: 400; }
.hint a, a.hint { color: var(--dim); }
.hint a:hover, a.hint:hover { color: var(--text); }
label { display: grid; gap: 7px; font-size: 13px; font-weight: 600; color: var(--dim); }
form.stack { display: grid; gap: 14px; max-width: 560px; align-content: start; }
.box form.stack, .split form.stack { max-width: none; }

/* section headings with a link on the right, like a shelf */
.shelf { display: flex; align-items: center; gap: 12px; margin: 48px 0 18px; }
.shelf h2 { margin: 0; display: flex; align-items: center; gap: 10px; }
.shelf h2 .i { color: var(--accent); }
.shelf .more { margin-left: auto; display: inline-flex; align-items: center; gap: 6px; color: var(--dim); font-weight: 600; font-size: 14px; padding: 7px 12px; border-radius: 10px; border: 1px solid var(--stroke); }
.shelf .more:hover { color: var(--text); border-color: var(--stroke-2); }

/* pack cards */
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(270px, 1fr)); gap: 22px; }
.card { display: flex; flex-direction: column; border-radius: var(--radius); background: var(--panel); border: 1px solid var(--stroke); overflow: hidden;
  transition: transform .18s ease, box-shadow .18s ease, border-color .18s ease; }
.card:hover { transform: translateY(-4px); border-color: transparent; box-shadow: 0 0 0 1px rgba(139,108,255,.65), 0 22px 46px -18px rgba(110,108,255,.65); }
.card .frame { position: relative; aspect-ratio: 16 / 9; overflow: hidden; background: #05060c; }
.card .shot { width: 100%; height: 100%; object-fit: cover; display: block; transition: transform .35s ease; }
.card:hover .shot { transform: scale(1.045); }
.card .frame::after { content: ""; position: absolute; inset: 0; background: linear-gradient(180deg, rgba(0,0,0,.35), transparent 30%, transparent 70%, rgba(0,0,0,.45)); pointer-events: none; }
.card .tags { position: absolute; left: 10px; top: 10px; right: 10px; display: flex; gap: 6px; flex-wrap: wrap; z-index: 1; }
.card .tags .right { margin-left: auto; }
.tag { display: inline-flex; align-items: center; gap: 5px; padding: 3px 9px; border-radius: 7px; font-size: 11px; font-weight: 800; letter-spacing: .05em; text-transform: uppercase;
  color: #fff; background: rgba(9,11,20,.78); border: 1px solid rgba(255,255,255,.16); backdrop-filter: blur(6px); }
.tag.free { background: linear-gradient(120deg, #14d9a8, #0fb98d); border-color: transparent; color: #04241b; }
.tag.paid { background: var(--brand); border-color: transparent; }
.tag.kind { text-transform: none; letter-spacing: 0; font-weight: 700; font-size: 12px; }
.card .play { position: absolute; right: 10px; bottom: 10px; z-index: 1; width: 34px; height: 34px; border-radius: 50%; display: grid; place-items: center;
  background: rgba(9,11,20,.75); border: 1px solid rgba(255,255,255,.2); color: #fff; }
.card .meta { padding: 14px 16px 16px; display: grid; gap: 6px; }
.card .name { font-weight: 750; font-size: 16px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; letter-spacing: -.01em; }
.card .by { color: var(--faint); font-size: 13px; display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.card .by .stat { display: inline-flex; align-items: center; gap: 5px; }

/* catalogue */
.banner { position: relative; overflow: hidden; border-radius: 22px; padding: 34px 36px; margin-bottom: 26px; border: 1px solid var(--stroke);
  background: radial-gradient(600px 260px at 85% 20%, rgba(20,227,165,.22), transparent 70%), radial-gradient(700px 300px at 10% 100%, rgba(155,107,255,.32), transparent 70%), linear-gradient(135deg, #171b33, #10132a); }
.banner h1 { font-size: 36px; margin-bottom: 8px; }
.banner p { margin: 0; color: var(--dim); max-width: 640px; font-size: 16px; }
.banner .count { position: absolute; right: 36px; bottom: 30px; text-align: right; color: var(--dim); font-size: 13px; }
.banner .count b { display: block; font-size: 34px; color: var(--text); line-height: 1; letter-spacing: -.03em; }
.toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-bottom: 22px; }
.toolbar .label { color: var(--faint); font-size: 13px; font-weight: 600; margin-right: 2px; }
.chip { display: inline-flex; align-items: center; gap: 6px; padding: 7px 14px; border-radius: 30px; border: 1px solid var(--stroke); color: var(--dim); font-size: 13px; font-weight: 650; background: rgba(255,255,255,.02); }
.chip:hover { color: var(--text); border-color: var(--stroke-2); }
.chip.on { color: #fff; background: rgba(139,108,255,.2); border-color: rgba(139,108,255,.6); }
.pager { display: flex; justify-content: center; align-items: center; gap: 12px; margin-top: 34px; color: var(--faint); font-size: 14px; }

/* pack page */
.crumbs { display: flex; align-items: center; gap: 6px; color: var(--faint); font-size: 13px; margin-bottom: 18px; flex-wrap: wrap; }
.crumbs a:hover { color: var(--text); }
.detail { display: grid; grid-template-columns: minmax(0, 1.65fr) minmax(320px, 1fr); gap: 30px; align-items: start; }
.media { position: relative; border-radius: 20px; overflow: hidden; border: 1px solid var(--stroke); background: #05060c; box-shadow: var(--shadow); }
.media::before { content: ""; position: absolute; inset: -40%; z-index: -1; background: var(--brand); filter: blur(90px); opacity: .25; }
.media .shot { display: block; width: 100%; aspect-ratio: 16 / 9; object-fit: contain; background: #05060c; }
.side { position: sticky; top: 86px; display: grid; gap: 16px; }
.buy { padding: 24px; border-radius: 20px; background: linear-gradient(var(--panel), var(--panel)) padding-box, linear-gradient(160deg, rgba(155,107,255,.6), rgba(255,255,255,.06) 40%, rgba(20,217,168,.4)) border-box; border: 1px solid transparent; }
.buy h1 { font-size: 27px; margin: 10px 0 12px; }
.buy .tags { display: flex; gap: 6px; flex-wrap: wrap; }
.buy .tag { background: var(--panel-3); }
.buy .tag.free { background: linear-gradient(120deg, #14d9a8, #0fb98d); }
.buy .tag.paid { background: var(--brand); }
.creator { display: flex; align-items: center; gap: 10px; margin-bottom: 20px; color: var(--dim); font-size: 14px; }
.creator b { color: var(--text); }
.creator:hover b { text-decoration: underline; }
.actions { display: grid; gap: 10px; }
.actions form { display: grid; }
.owned { display: flex; align-items: center; gap: 8px; padding: 11px 14px; border-radius: 12px; background: rgba(47,224,160,.1); border: 1px solid rgba(47,224,160,.35); color: var(--ok); font-weight: 700; }
.perks { display: grid; gap: 14px; margin: 22px 0 0; padding: 20px 0 0; border-top: 1px solid var(--stroke); list-style: none; }
.perks li { display: grid; grid-template-columns: 36px 1fr; gap: 12px; align-items: center; font-size: 14px; color: var(--dim); }
.perks li b { display: block; color: var(--text); font-size: 14px; }
.perks .ic { width: 36px; height: 36px; border-radius: 10px; display: grid; place-items: center; background: rgba(139,108,255,.14); color: #b9a5ff; }
.stats { display: grid; grid-template-columns: repeat(3, 1fr); gap: 10px; }
.stats div { padding: 14px; border-radius: 14px; background: var(--panel); border: 1px solid var(--stroke); }
.stats b { display: block; font-size: 20px; letter-spacing: -.02em; }
.stats span { color: var(--faint); font-size: 12px; font-weight: 600; text-transform: uppercase; letter-spacing: .05em; }
.inside { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 12px; }
.piece { display: flex; align-items: center; gap: 12px; padding: 14px; border-radius: 14px; background: var(--panel); border: 1px solid var(--stroke); }
.piece .ic { width: 40px; height: 40px; border-radius: 11px; display: grid; place-items: center; background: var(--panel-3); color: #c9bcff; flex-shrink: 0; }
.piece b { display: block; font-size: 14px; }
.piece small { display: block; color: var(--faint); font-size: 12px; }
.creator small { display: block; color: var(--faint); font-size: 12px; }
.legal { display: grid; grid-template-columns: 240px minmax(0, 1fr); gap: 36px; align-items: start; }
.legal nav { position: sticky; top: 86px; display: grid; gap: 4px; }
.legal nav a { padding: 8px 12px; border-radius: 10px; color: var(--dim); font-weight: 600; font-size: 14px; }
.legal nav a.on, .legal nav a:hover { color: var(--text); background: var(--panel); }
.legal article { max-width: 780px; color: var(--dim); font-size: 15px; }
.legal article h1 { color: var(--text); }
.legal article h2 { color: var(--text); font-size: 18px; margin: 30px 0 10px; }
.legal article p, .legal article li { line-height: 1.7; }
.legal article b { color: var(--text); }
.legal article ul, .legal article ol { padding-left: 22px; }
.legal article li + li { margin-top: 6px; }
.legal .meta { color: var(--faint); font-size: 13px; margin-bottom: 18px; }
label.check { display: flex; align-items: flex-start; gap: 10px; color: var(--text); font-weight: 500; font-size: 14px; line-height: 1.5; cursor: pointer; }
label.check input { width: 18px; height: 18px; margin-top: 2px; flex-shrink: 0; accent-color: var(--accent); }
label.check a { color: var(--text); text-decoration: underline; }
.docs { display: grid; gap: 10px; margin: 18px 0; }
.docs a { display: flex; align-items: center; gap: 12px; padding: 14px 16px; border-radius: 14px; background: var(--panel); border: 1px solid var(--stroke); }
.docs a:hover { border-color: var(--stroke-2); }
.docs b { display: block; }
.docs span.hint { display: block; }
.docs .new { margin-left: auto; }
pre.record { white-space: pre-wrap; word-break: break-all; padding: 14px; border-radius: 12px; background: rgba(0,0,0,.35); border: 1px solid var(--stroke); font: 12px/1.6 ui-monospace, Consolas, monospace; color: var(--dim); }
@media (max-width: 900px) { .legal { grid-template-columns: 1fr; } .legal nav { position: static; display: flex; flex-wrap: wrap; } }
.gallery { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 12px; }
.art { display: flex; flex-direction: column; border-radius: 14px; overflow: hidden; background: var(--panel); border: 1px solid var(--stroke); transition: border-color .15s ease, transform .15s ease; }
.art:hover { border-color: rgba(139,108,255,.6); transform: translateY(-2px); }
.art .pic { display: grid; place-items: center; aspect-ratio: 16 / 10; padding: 10px;
  background: repeating-conic-gradient(#171b2e 0% 25%, #12152a 0% 50%) 50% / 18px 18px; }
.art .pic img { max-width: 100%; max-height: 100%; object-fit: contain; }
.art.small .pic img { width: 56px; height: 56px; image-rendering: auto; }
.art .cap { padding: 8px 10px; font-size: 12px; color: var(--faint); }
.art .cap b { display: block; color: var(--text); font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
h3.group { display: flex; align-items: center; gap: 8px; margin: 22px 0 10px; font-size: 15px; }
h3.group span { color: var(--faint); font-size: 12px; font-weight: 700; padding: 1px 8px; border-radius: 10px; background: rgba(255,255,255,.06); }
.gallery.tight { grid-template-columns: repeat(auto-fill, minmax(120px, 1fr)); }
.gallery.tight .art .pic { aspect-ratio: 1; }
.kindpick { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 8px; }
.kindpick label { display: flex; align-items: center; gap: 8px; padding: 9px 12px; border-radius: 10px; border: 1px solid var(--stroke); background: rgba(255,255,255,.02); color: var(--text); font-weight: 600; cursor: pointer; }
.kindpick input { width: auto; accent-color: var(--accent); }
fieldset { border: 0; padding: 0; margin: 0; display: grid; gap: 8px; }
legend { font-size: 13px; font-weight: 600; color: var(--dim); margin-bottom: 7px; padding: 0; }
.desc { white-space: pre-wrap; color: var(--dim); margin: 0; font-size: 15px; }
.facts { display: grid; grid-template-columns: auto 1fr; gap: 10px 18px; margin: 0; font-size: 14px; }
.facts dt { color: var(--faint); }
.facts dd { margin: 0; overflow-wrap: anywhere; }
.status { display: inline-block; padding: 2px 10px; border-radius: 20px; font-size: 12px; font-weight: 700; }
.status.pending { color: var(--warn); background: rgba(251,191,36,.14); }
.status.approved { color: var(--ok); background: rgba(47,224,160,.14); }
.status.rejected, .status.withdrawn { color: var(--bad); background: rgba(255,92,122,.14); }
video.shot { display: block; }

/* landing */
.hero { display: grid; grid-template-columns: minmax(0, 1.05fr) minmax(0, 1fr); gap: 48px; align-items: center; padding: 40px 0 30px; }
.eyebrow { display: inline-flex; align-items: center; gap: 8px; padding: 6px 14px 6px 8px; border-radius: 30px; font-size: 13px; font-weight: 650; color: var(--dim);
  background: rgba(255,255,255,.04); border: 1px solid var(--stroke-2); margin-bottom: 22px; }
.eyebrow b { padding: 2px 9px; border-radius: 20px; background: var(--brand); color: #fff; font-size: 11px; letter-spacing: .06em; text-transform: uppercase; }
.hero h1 { font-size: 60px; line-height: 1.02; letter-spacing: -.045em; margin: 0 0 20px; }
.hero h1 span, .grad { background: var(--brand); -webkit-background-clip: text; background-clip: text; color: transparent; }
.hero p.lead { color: var(--dim); font-size: 18px; max-width: 560px; margin: 0 0 30px; }
.hero .ctas { display: flex; gap: 12px; flex-wrap: wrap; align-items: center; }
.hero .fine { margin-top: 16px; color: var(--faint); font-size: 13px; }
.hero .fine a { color: var(--dim); text-decoration: underline; text-underline-offset: 3px; }
.stage { position: relative; aspect-ratio: 4 / 3.1; }
.stage::before { content: ""; position: absolute; inset: 8% 6%; background: var(--brand); filter: blur(80px); opacity: .35; border-radius: 50%; }
.stage .win { position: absolute; border-radius: 16px; overflow: hidden; border: 1px solid rgba(255,255,255,.14); background: #05060c; box-shadow: 0 30px 60px -20px rgba(0,0,0,.85); }
.stage .win img { display: block; width: 100%; aspect-ratio: 16 / 9; object-fit: cover; }
.stage .win .bar { display: flex; gap: 6px; padding: 9px 12px; background: rgba(18,22,39,.95); border-bottom: 1px solid var(--stroke); }
.stage .win .bar i { width: 9px; height: 9px; border-radius: 50%; background: rgba(255,255,255,.18); }
.stage .w1 { left: 0; top: 4%; width: 78%; z-index: 2; transform: rotate(-2.5deg); }
.stage .w2 { right: 0; top: 34%; width: 62%; z-index: 3; transform: rotate(3deg); }
.stage .w3 { left: 10%; bottom: 0; width: 46%; z-index: 1; transform: rotate(-6deg); opacity: .85; }
.stage .live { position: absolute; z-index: 4; left: 4%; top: 0; display: inline-flex; align-items: center; gap: 7px; padding: 6px 12px; border-radius: 9px; background: #ff3b5c; color: #fff; font-weight: 800; font-size: 12px; letter-spacing: .08em; box-shadow: 0 10px 24px -8px rgba(255,59,92,.8); }
.stage .live::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: #fff; animation: pulse 1.6s ease-in-out infinite; }
.stage .logo { position: absolute; inset: 0; display: grid; place-items: center; }
.stage .logo img { width: 46%; border-radius: 28%; box-shadow: 0 30px 80px -20px rgba(139,108,255,.9); }
@keyframes pulse { 50% { opacity: .3; } }
.platforms { display: flex; flex-wrap: wrap; align-items: center; justify-content: center; gap: 10px 26px; padding: 22px; margin: 26px 0 0; border-radius: 18px; border: 1px solid var(--stroke); background: rgba(255,255,255,.02); color: var(--dim); font-weight: 700; }
.platforms .label { color: var(--faint); font-size: 13px; font-weight: 600; }
.platforms span.p { display: inline-flex; align-items: center; gap: 8px; }
.platforms span.p::before { content: ""; width: 8px; height: 8px; border-radius: 50%; background: var(--c, var(--accent)); box-shadow: 0 0 12px var(--c, var(--accent)); }
.p.twitch { --c: #a970ff; } .p.youtube { --c: #ff4e45; } .p.kick { --c: #53fc18; } .p.facebook { --c: #1877f2; } .p.trovo { --c: #19d66b; } .p.tiktok { --c: #25f4ee; } .p.rtmp { --c: #f5f6ff; }
.tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 16px; }
.tile { position: relative; overflow: hidden; display: flex; flex-direction: column; justify-content: flex-end; gap: 4px; min-height: 150px; padding: 18px; border-radius: 18px; border: 1px solid var(--stroke);
  background: radial-gradient(260px 160px at 100% 0%, var(--glow), transparent 70%), var(--panel); transition: transform .18s ease, border-color .18s ease; }
.tile:hover { transform: translateY(-3px); border-color: var(--stroke-2); }
.tile .ic { position: absolute; top: 18px; left: 18px; width: 46px; height: 46px; border-radius: 13px; display: grid; place-items: center; background: rgba(255,255,255,.07); color: #fff; }
.tile b { font-size: 17px; }
.tile span { color: var(--faint); font-size: 13px; }
.tile.theme { --glow: rgba(155,107,255,.45); } .tile.overlay { --glow: rgba(79,124,255,.45); } .tile.alerts { --glow: rgba(255,92,122,.4); }
.tile.transition { --glow: rgba(20,227,165,.38); } .tile.scene { --glow: rgba(251,191,36,.35); }
.tile.emotes { --glow: rgba(255,209,102,.38); } .tile.stickers { --glow: rgba(255,95,183,.4); }
.tile.banners { --glow: rgba(34,227,255,.38); } .tile.panels { --glow: rgba(178,107,255,.42); }
.shelf h2 small { font-size: 14px; font-weight: 500; color: var(--faint); letter-spacing: 0; margin-left: 4px; }
.community { margin-top: 56px; padding: 36px; border-radius: 24px; border: 1px solid var(--stroke);
  background: radial-gradient(600px 300px at 100% 0%, rgba(20,227,165,.14), transparent 70%), radial-gradient(700px 320px at 0% 100%, rgba(155,107,255,.22), transparent 70%), var(--bg-2); }
.community .intro { max-width: 720px; }
.community h2 { font-size: 34px; margin: 0 0 12px; letter-spacing: -.03em; }
.community .intro p { color: var(--dim); font-size: 16px; margin: 0 0 26px; }
.pillars { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 16px; }
.pillar { padding: 20px; border-radius: 18px; background: rgba(255,255,255,.03); border: 1px solid var(--stroke); }
.pillar .ic { width: 44px; height: 44px; border-radius: 12px; display: grid; place-items: center; margin-bottom: 14px; background: rgba(139,108,255,.16); color: #c3b2ff; }
.pillar b { display: block; font-size: 16px; margin-bottom: 6px; }
.pillar span:last-child { color: var(--dim); font-size: 14px; }
.creators { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-top: 26px; padding-top: 22px; border-top: 1px solid var(--stroke); }
.creators .label { display: inline-flex; align-items: center; gap: 8px; color: var(--faint); font-size: 13px; font-weight: 650; margin-right: 6px; }
.maker { display: inline-flex; align-items: center; gap: 10px; padding: 6px 14px 6px 6px; border-radius: 40px; background: var(--panel); border: 1px solid var(--stroke); }
.maker:hover { border-color: var(--stroke-2); }
.maker b { display: block; font-size: 14px; line-height: 1.2; }
.maker small { color: var(--faint); font-size: 12px; }
.maker.join { border-style: dashed; }
.maker.join .initial { background: transparent; border: 1px dashed var(--stroke-2); color: var(--dim); }
.features { display: grid; grid-template-columns: repeat(auto-fit, minmax(250px, 1fr)); gap: 16px; }
.feature { padding: 22px; border-radius: 18px; background: var(--panel); border: 1px solid var(--stroke); }
.feature .ic { width: 44px; height: 44px; border-radius: 12px; display: grid; place-items: center; margin-bottom: 14px; background: var(--brand); color: #fff; box-shadow: 0 10px 26px -10px rgba(110,108,255,.9); }
.feature b { display: block; font-size: 16px; margin-bottom: 6px; }
.feature span { color: var(--dim); font-size: 14px; }
.steps { counter-reset: step; display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 16px; padding: 0; margin: 0; list-style: none; }
.steps li { counter-increment: step; position: relative; padding: 56px 20px 20px; border-radius: 18px; background: var(--panel); border: 1px solid var(--stroke); color: var(--dim); font-size: 14px; }
.steps li b { color: var(--text); }
.steps li a { color: var(--text); text-decoration: underline; text-underline-offset: 3px; }
.steps li::before { content: counter(step); position: absolute; left: 20px; top: 18px; width: 28px; height: 28px; border-radius: 9px; background: var(--brand); color: #fff; font-weight: 800; font-size: 14px; display: grid; place-items: center; }
.cta { display: flex; align-items: center; gap: 24px; flex-wrap: wrap; margin-top: 56px; padding: 34px 36px; border-radius: 22px; border: 1px solid var(--stroke);
  background: radial-gradient(500px 220px at 0% 0%, rgba(155,107,255,.35), transparent 70%), radial-gradient(500px 220px at 100% 100%, rgba(20,227,165,.22), transparent 70%), var(--panel); }
.cta div { flex: 1; min-width: 260px; }
.cta h2 { margin: 0 0 6px; font-size: 24px; }
.cta p { margin: 0; color: var(--dim); }

/* lists of packs on account pages */
.rows { display: grid; gap: 12px; }
.row { display: flex; align-items: center; gap: 16px; padding: 12px; border-radius: 14px; background: var(--panel); border: 1px solid var(--stroke); }
.row .thumb { width: 132px; aspect-ratio: 16 / 9; object-fit: cover; border-radius: 9px; background: #000; flex-shrink: 0; }
.row .grow { flex: 1; min-width: 0; }
.row form { display: flex; gap: 8px; align-items: center; }
.row form input { width: 220px; }
.screen { margin-top: 8px; font-size: 13px; }
.screen .flags { list-style: none; margin: 0 0 6px; padding: 0; display: grid; gap: 5px; }
.screen details { margin-top: 6px; }
.screen summary { cursor: pointer; }
.device { display: flex; gap: 10px; align-items: center; margin-top: 10px; }
.device span.grow { flex: 1; }
.providers { display: grid; gap: 10px; max-width: 380px; margin-bottom: 26px; }
.profile { display: flex; align-items: center; gap: 18px; margin-bottom: 28px; }
.profile .avatar, .profile .initial { width: 72px; height: 72px; font-size: 30px; box-shadow: 0 10px 30px -10px rgba(139,108,255,.8); }
.profile h1 { margin: 0 0 4px; }
.code { font: 700 28px/1 ui-monospace, Consolas, monospace; letter-spacing: .18em; }
.price { display: inline-block; padding: 1px 8px; border-radius: 20px; font-size: 12px; font-weight: 700; color: #fff; background: rgba(139,108,255,.35); }
.price.free { color: var(--ok); background: rgba(47,224,160,.14); }
table.money { width: 100%; border-collapse: collapse; font-size: 14px; }
table.money td, table.money th { padding: 9px 10px; border-bottom: 1px solid var(--stroke); text-align: left; }
table.money td.n, table.money th.n { text-align: right; font-variant-numeric: tabular-nums; }

/* footer */
footer { margin-top: 40px; border-top: 1px solid var(--stroke); background: rgba(13,16,32,.7); }
.foot { max-width: 1280px; margin: 0 auto; padding: 40px 28px 20px; display: grid; grid-template-columns: 1.5fr repeat(4, 1fr); gap: 28px; }
.foot div { display: grid; gap: 9px; align-content: start; font-size: 14px; }
.foot b { font-size: 13px; text-transform: uppercase; letter-spacing: .08em; color: var(--faint); margin-bottom: 4px; }
.foot div a { color: var(--dim); }
.foot div a:hover { color: var(--text); }
.foot .about p { color: var(--faint); margin: 6px 0 0; max-width: 340px; }
footer .small { max-width: 1280px; margin: 0 auto; padding: 16px 28px 28px; color: var(--faint); font-size: 12px; border-top: 1px solid var(--stroke); }

@media (max-width: 1080px) {
  nav.primary a { padding: 8px 9px; }
  .hero { grid-template-columns: 1fr; gap: 24px; }
  .hero h1 { font-size: 46px; }
  .stage { max-width: 620px; }
}
@media (max-width: 900px) {
  .top { flex-wrap: wrap; gap: 10px 14px; padding: 10px 16px; }
  .search { order: 3; max-width: none; flex-basis: 100%; margin: 0; }
  .end { margin-left: auto; }
  nav.primary { order: 4; flex-basis: 100%; overflow-x: auto; }
  .detail { grid-template-columns: 1fr; }
  .side { position: static; }
  .detail > .main-col { display: contents; }
  .detail .main-col > * { order: 2; } .detail .media { order: 0; } .detail .side { order: 1; }
  .detail { gap: 18px; } .detail .main-col > h2 { margin: 18px 0 0; }
  .foot { grid-template-columns: 1fr 1fr; }
}
@media (max-width: 640px) {
  main { padding: 20px 16px 48px; }
  .cats .inner { padding: 10px 16px; }
  .hero h1 { font-size: 38px; }
  .banner { padding: 24px 20px; }
  .banner h1 { font-size: 28px; }
  .banner .count { position: static; text-align: left; margin-top: 16px; }
  .who span:last-child, .end .btn.primary .label { display: none; }
  .row { flex-wrap: wrap; }
  .row .thumb { width: 100%; }
  .stats { grid-template-columns: 1fr 1fr 1fr; }
  .grid { grid-template-columns: 1fr; }
  .foot { grid-template-columns: 1fr; padding: 30px 16px 16px; }
  footer .small { padding: 14px 16px 24px; }
  .cta { padding: 24px 20px; }
}
@media (prefers-reduced-motion: reduce) { * { transition: none !important; animation: none !important; } }
`

/** Changes whenever the stylesheet does, so a browser never pairs a new page with an old cached copy. */
export const STYLE_VERSION = [...STYLE].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7).toString(36)
