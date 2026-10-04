/**
 * Automatic screening of an upload, for the reviewer.
 *
 * Nothing here publishes or rejects a pack - a person still decides. It reads
 * every file and every word of an upload and tells the reviewer what to look
 * at: a file another creator has already published, the name of another
 * store, sexual wording, or a picture a vision model says shows nudity.
 *
 * Words are checked as the upload arrives. Files are checked afterwards, a
 * few at a time, by `runScreening` - straight after the upload and again from
 * the cron trigger until none are waiting - because looking at sixty pictures
 * takes longer than a browser should be kept waiting.
 *
 * What it cannot do is said plainly to the reviewer rather than hidden: video
 * is not watched, and a theme copied from another store is only caught when
 * it still carries that store's name or matches a file already here.
 */
import type { Env } from './index'
import { imageInfo } from './graphics'

export interface Finding {
  kind: 'copy' | 'brand' | 'sexual'
  detail: string
  /** The pack a copied file was found in. */
  pack?: string
}

/** A file waiting to be screened: where it is, and what the reviewer calls it. */
export interface Item {
  /** 'preview', 'video', 'graphic:<n>' or 'asset:<id>'. */
  ref: string
  label: string
}

/** Where an upload's files are kept, and how a pack's own files are read out of it. */
export interface Store {
  key(packId: string, ref: string): string
  packKey(packId: string): string
}

export const SCREEN_MODEL = '@cf/mistralai/mistral-small-3.1-24b-instruct'
/** Larger pictures are left for the reviewer: they do not fit in one request to the model. */
const MAX_LOOK_BYTES = 4 * 1024 * 1024
/** Smaller files are too ordinary - a blank pixel, a click - for a match to mean anything. */
const MIN_COPY_BYTES = 2048
const MAX_TRIES = 3

/* ---------------------------------------------------------------- words ---*/

const SEXUAL = /\b(nsfw|nudes?|nudity|naked|porn\w*|hentai|xxx|sexy?|sexual|lewd|ecchi|boobs?|tits|ahegao|onlyfans|fetish\w*|erotic\w*)\b|\b18\+/i

/**
 * Stores and stock libraries whose work turns up re-uploaded, by the names
 * their files carry. A name counts between anything that is not a letter or a
 * digit, so "Streamlabs_frame.png" is caught and "etsypher" is not.
 */
const BRANDS: [RegExp, string][] = (
  [
    ['own3d', 'OWN3D'],
    ['nerd[\\s_-]*or[\\s_-]*die', 'Nerd or Die'],
    ['stream[\\s_-]?labs', 'Streamlabs'],
    ['stream[\\s_-]?elements', 'StreamElements'],
    ['visuals[\\s_-]*by[\\s_-]*impulse', 'Visuals by Impulse'],
    ['stream[\\s_-]?designz', 'StreamDesignz'],
    ['placeit', 'Placeit'],
    ['kudos\\.tv', 'Kudos'],
    ['fiverr', 'Fiverr'],
    ['etsy', 'Etsy'],
    ['envato|videohive|graphicriver', 'Envato'],
    ['motion[\\s_-]?array', 'Motion Array'],
    ['shutterstock', 'Shutterstock'],
    ['getty[\\s_-]?images|istock(?:photo)?', 'Getty Images'],
    ['adobe[\\s_-]?stock', 'Adobe Stock'],
    ['freepik', 'Freepik']
  ] as [string, string][]
).map(([name, brand]) => [new RegExp(`(?<![a-z0-9])(?:${name})(?![a-z0-9])`, 'i'), brand])

/** What is wrong with some wording, if anything. `where` says what the words were. */
export function screenText(text: string, where: string): Finding[] {
  const found: Finding[] = []
  const sexual = SEXUAL.exec(text)
  if (sexual) found.push({ kind: 'sexual', detail: `${where} uses the word "${sexual[0].toLowerCase()}"` })
  for (const [pattern, brand] of BRANDS) {
    if (pattern.test(text)) found.push({ kind: 'brand', detail: `${where} names ${brand}` })
  }
  return found
}

/* ---------------------------------------------------------------- queue ---*/

const stateOf = (findings: Finding[], note: string): string => (findings.length ? 'flagged' : note ? 'unchecked' : 'clear')

/**
 * Records what an upload's words say and queues its files. `words` are pairs
 * of what the text is ("The description") and the text itself.
 */
export async function enqueue(env: Env, packId: string, words: [string, string][], items: Item[]): Promise<void> {
  const findings = words.flatMap(([where, text]) => screenText(text, where))
  const insert = env.DB.prepare(
    'INSERT OR IGNORE INTO screenings (pack_id, ref, label, state, findings, checked_at) VALUES (?, ?, ?, ?, ?, ?)'
  )
  const rows = [
    insert.bind(packId, 'text', 'Its wording', stateOf(findings, ''), JSON.stringify(findings.slice(0, 12)), Date.now()),
    ...items.map((item) => insert.bind(packId, item.ref, item.label.slice(0, 120), 'waiting', '[]', null))
  ]
  for (let i = 0; i < rows.length; i += 50) await env.DB.batch(rows.slice(i, i + 50))
}

/* ---------------------------------------------------------------- files ---*/

const hex = (buffer: ArrayBuffer): string => [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('')

function fromBase64(base64: string): Uint8Array {
  const binary = atob(base64)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

function toBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary)
}

const latin1 = new TextDecoder('latin1')

/** The parts of a file where its maker's name is written: the start, and the end. */
const margins = (bytes: Uint8Array): string =>
  latin1.decode(bytes.subarray(0, 131072)) + (bytes.length > 147456 ? latin1.decode(bytes.subarray(bytes.length - 16384)) : '')

const PROMPT = `You check pictures submitted to a library of livestream overlays, emotes and banners. The library allows no sexual content. Look at the picture and answer with one JSON object and nothing else:
{"nudity": true or false, "sexual": true or false, "marks": "any watermark, store name, artist signature or stock-photo mark written on the picture, else empty", "why": "under ten words"}
"nudity" is exposed breasts, buttocks or genitals, drawn or photographed. "sexual" is sexual acts, sexually suggestive poses, lingerie or fetish imagery, drawn or photographed. Game characters, cartoon mascots and people in ordinary clothes are neither.`

class OutOfAllowance extends Error {}

/** Asks the vision model about one picture. Throws when it could not be asked. */
async function look(env: Env, bytes: Uint8Array, type: string, label: string): Promise<Finding[]> {
  let out: unknown
  try {
    out = await env.AI!.run(env.SCREEN_MODEL || SCREEN_MODEL, {
      messages: [
        { role: 'system', content: PROMPT },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Check this picture.' },
            { type: 'image_url', image_url: { url: `data:${type};base64,${toBase64(bytes)}` } }
          ]
        }
      ],
      max_tokens: 160,
      temperature: 0
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    // The day's free allowance is used up: nothing more can be asked until tomorrow.
    if (/neuron|allocation|quota|rate.?limit|capacity|\b429\b|\b4006\b|\b3040\b/i.test(message)) throw new OutOfAllowance(message)
    throw new Error(message.slice(0, 160))
  }
  const said = out as { response?: unknown; result?: unknown; choices?: { message?: { content?: unknown } }[] }
  const answer = said?.response ?? said?.result ?? said?.choices?.[0]?.message?.content ?? out
  let verdict: { nudity?: unknown; sexual?: unknown; marks?: unknown; why?: unknown }
  try {
    verdict = typeof answer === 'string' ? JSON.parse(answer.slice(answer.indexOf('{'), answer.lastIndexOf('}') + 1)) : (answer as typeof verdict)
  } catch {
    throw new Error('the model did not give an answer that could be read')
  }
  if (!verdict || typeof verdict !== 'object' || !('nudity' in verdict || 'sexual' in verdict)) {
    throw new Error('the model did not give an answer that could be read')
  }
  const yes = (v: unknown): boolean => v === true || v === 'true'
  const why = typeof verdict.why === 'string' && verdict.why.trim() ? `: ${verdict.why.trim().slice(0, 80)}` : ''
  const found: Finding[] = []
  if (yes(verdict.nudity)) found.push({ kind: 'sexual', detail: `${label} looks like nudity${why}` })
  else if (yes(verdict.sexual)) found.push({ kind: 'sexual', detail: `${label} looks sexual${why}` })
  if (typeof verdict.marks === 'string') {
    for (const finding of screenText(verdict.marks, `A mark on ${label}`)) if (finding.kind === 'brand') found.push(finding)
  }
  return found
}

interface Waiting {
  pack_id: string
  ref: string
  label: string
  tries: number
  owner_id: string
  created_at: number
}

/** Screens one file: is it somebody else's, whose name is in it, and what does it show. */
async function check(env: Env, row: Waiting, bytes: Uint8Array | null): Promise<void> {
  const done = (findings: Finding[], note: string, sha = ''): Promise<unknown> =>
    env.DB.prepare('UPDATE screenings SET state = ?, findings = ?, note = ?, sha256 = ?, checked_at = ? WHERE pack_id = ? AND ref = ?')
      .bind(stateOf(findings, note), JSON.stringify(findings), note, sha, Date.now(), row.pack_id, row.ref)
      .run()
  if (!bytes) return void (await done([], 'the file could not be read'))

  const sha = hex(await crypto.subtle.digest('SHA-256', bytes))
  const findings: Finding[] = []
  if (bytes.length >= MIN_COPY_BYTES) {
    // Whoever published a file first is taken to be its owner.
    const twin = await env.DB.prepare(
      `SELECT packs.id, packs.name, users.name AS owner FROM screenings
         JOIN packs ON packs.id = screenings.pack_id JOIN users ON users.id = packs.owner_id
        WHERE screenings.sha256 = ?1 AND packs.owner_id != ?2 AND packs.created_at <= ?3
        ORDER BY packs.created_at LIMIT 1`
    )
      .bind(sha, row.owner_id, row.created_at)
      .first<{ id: string; name: string; owner: string }>()
    if (twin) findings.push({ kind: 'copy', detail: `${row.label} is the same file as one in "${twin.name}" by ${twin.owner}`, pack: twin.id })
  }
  for (const finding of screenText(margins(bytes), `The file data of ${row.label}`)) if (finding.kind === 'brand') findings.push(finding)

  let note = ''
  const image = imageInfo(bytes)
  if (image) {
    if (!env.AI) note = 'pictures are not being looked at - the picture check is switched off'
    else if (bytes.length > MAX_LOOK_BYTES) note = 'too large to be looked at automatically'
    else {
      try {
        findings.push(...(await look(env, bytes, image.type, row.label)))
      } catch (error) {
        if (error instanceof OutOfAllowance) throw error
        if (row.tries + 1 < MAX_TRIES) {
          await env.DB.prepare('UPDATE screenings SET tries = tries + 1, sha256 = ? WHERE pack_id = ? AND ref = ?').bind(sha, row.pack_id, row.ref).run()
          return
        }
        note = `could not be looked at (${(error as Error).message})`
      }
    }
  } else if (row.ref === 'video' || /\.(mp4|m4v|mov|webm|mkv|ogv)$/i.test(row.label)) {
    note = 'video is not watched automatically'
  } else if (/\.(svg|bmp)$/i.test(row.label)) {
    if (/\.svg$/i.test(row.label)) findings.push(...screenText(new TextDecoder().decode(bytes.subarray(0, 524288)), `The text in ${row.label}`))
    note = 'this kind of picture is not looked at automatically'
  }
  await done(findings, note, sha)
}

/**
 * Works through files that are waiting, oldest pack first - or `first`, a pack
 * that has just arrived - until they are done or `budgetMs` has passed.
 */
export async function runScreening(env: Env, store: Store, budgetMs: number, first = ''): Promise<void> {
  const until = Date.now() + budgetMs
  const { results } = await env.DB.prepare(
    `SELECT screenings.pack_id, screenings.ref, screenings.label, screenings.tries, packs.owner_id, packs.created_at
       FROM screenings JOIN packs ON packs.id = screenings.pack_id
      WHERE screenings.state = 'waiting'
      ORDER BY (screenings.pack_id = ?1) DESC, packs.created_at, screenings.pack_id, screenings.ref LIMIT 60`
  )
    .bind(first)
    .all<Waiting>()

  // A pack's own files are inside its one file, which is read once per pack.
  let opened = ''
  let assets: Record<string, { data?: string }> = {}
  const bytesOf = async (row: Waiting): Promise<Uint8Array | null> => {
    if (!row.ref.startsWith('asset:')) {
      const object = await env.PACKS.get(store.key(row.pack_id, row.ref))
      return object ? new Uint8Array(await object.arrayBuffer()) : null
    }
    if (opened !== row.pack_id) {
      opened = row.pack_id
      assets = {}
      try {
        const object = await env.PACKS.get(store.packKey(row.pack_id))
        assets = object ? ((await object.json()) as { assets?: typeof assets }).assets ?? {} : {}
      } catch {
        assets = {}
      }
    }
    const data = assets[row.ref.slice(6)]?.data
    try {
      return typeof data === 'string' ? fromBase64(data) : null
    } catch {
      return null
    }
  }

  // A few at a time: the model is slow, and each picture is held in memory while it looks.
  for (let i = 0; i < results.length && Date.now() < until; i += 4) {
    const batch = results.slice(i, i + 4)
    const files: (Uint8Array | null)[] = []
    for (const row of batch) files.push(await bytesOf(row))
    try {
      await Promise.all(batch.map((row, n) => check(env, row, files[n])))
    } catch (error) {
      if (error instanceof OutOfAllowance) return
      throw error
    }
  }
}

/* ------------------------------------------------------------- reviewer ---*/

export interface Screened {
  flagged: Finding[]
  /** What nothing looked at, and why. */
  unchecked: string[]
  waiting: number
  /** False for a pack published before screening existed and not yet gone back over. */
  seen: boolean
}

/** What screening has to say about each of these packs. */
export async function screeningOf(env: Env, packIds: string[]): Promise<Map<string, Screened>> {
  const out = new Map<string, Screened>(packIds.map((id) => [id, { flagged: [], unchecked: [], waiting: 0, seen: false }]))
  if (!packIds.length) return out
  const { results } = await env.DB.prepare(
    `SELECT pack_id, label, state, findings, note FROM screenings WHERE pack_id IN (${packIds.map(() => '?').join(', ')}) ORDER BY ref`
  )
    .bind(...packIds)
    .all<{ pack_id: string; label: string; state: string; findings: string; note: string }>()
  for (const row of results) {
    const entry = out.get(row.pack_id)
    if (!entry) continue
    entry.seen = true
    if (row.state === 'waiting') entry.waiting++
    try {
      entry.flagged.push(...(JSON.parse(row.findings) as Finding[]))
    } catch {
      // A row that cannot be read says nothing.
    }
    if (row.note) entry.unchecked.push(`${row.label} - ${row.note}`)
  }
  return out
}
