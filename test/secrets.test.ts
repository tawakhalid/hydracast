/**
 * The settings file keeps no secret in plain text: what is written holds
 * blanks where stream keys and credentials were, everything comes back when it
 * is read, an old plain file is noticed so it can be sealed, and a file whose
 * seal cannot be opened still loads - without its secrets.
 */
import { fromDisk, toDisk } from '../src/main/secrets'
import type { Sealer } from '../src/main/secrets'
import type { AppConfig } from '../src/shared/types'
import { DEFAULT_SETTINGS, DEFAULT_VIDEO } from '../src/shared/types'
import { DEFAULT_STUDIO } from '../src/shared/studio'

let failures = 0
const check = (label: string, pass: boolean, extra = ''): void => {
  if (!pass) failures++
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}${extra ? '   (' + extra + ')' : ''}`)
}

/** Stands in for Windows data protection: reversible, and plainly not the original text. */
const sealer: Sealer = {
  available: () => true,
  seal: (text) => Buffer.from(Buffer.from(text, 'utf-8').map((b) => b ^ 0x5a)),
  unseal: (data) => {
    if (data[0] === 0) throw new Error('cannot open')
    return Buffer.from(data.map((b) => b ^ 0x5a)).toString('utf-8')
  }
}

const config: AppConfig = {
  settings: { ...DEFAULT_SETTINGS, ingestKey: 'local-ingest-secret' },
  platforms: [
    {
      id: 'tw',
      kind: 'twitch',
      name: 'Twitch',
      url: 'rtmp://live.twitch.tv/app',
      streamKey: 'live_123_TWITCHKEY',
      enabled: true,
      video: { ...DEFAULT_VIDEO },
      chat: { enabled: true, channel: 'me' },
      viewers: { twitchClientId: 'public-id', twitchClientSecret: 'TWITCH-SECRET' }
    },
    {
      id: 'yt',
      kind: 'youtube',
      name: 'YouTube',
      url: 'rtmp://a.rtmp.youtube.com/live2',
      streamKey: 'yt-key-abc',
      enabled: false,
      video: { ...DEFAULT_VIDEO },
      chat: { enabled: true, youtubeApiKey: 'AIza-YOUTUBE' },
      viewers: {},
      oauth: { clientId: 'public.apps.googleusercontent.com', clientSecret: 'GOCSPX-GOOGLE' }
    }
  ],
  studio: DEFAULT_STUDIO
} as AppConfig

const written = toDisk(config, sealer)
const text = JSON.stringify(written)
for (const secret of ['live_123_TWITCHKEY', 'TWITCH-SECRET', 'yt-key-abc', 'AIza-YOUTUBE', 'GOCSPX-GOOGLE', 'local-ingest-secret']) {
  check(`the file never holds ${secret} in plain text`, !text.includes(secret))
}
check('it still holds what is not secret', text.includes('public-id') && text.includes('public.apps.googleusercontent.com') && text.includes('rtmp://live.twitch.tv/app') && text.includes('"channel":"me"'))
check('and says its secrets are sealed', typeof written.sealed === 'string' && written.sealedFormat === 1)

const read = fromDisk(JSON.parse(text), sealer)
const back = read.config as AppConfig
check('reading it back restores every secret', back.platforms[0].streamKey === 'live_123_TWITCHKEY' && back.platforms[0].viewers?.twitchClientSecret === 'TWITCH-SECRET' && back.platforms[1].streamKey === 'yt-key-abc' && back.platforms[1].chat.youtubeApiKey === 'AIza-YOUTUBE' && back.platforms[1].oauth?.clientSecret === 'GOCSPX-GOOGLE' && back.settings.ingestKey === 'local-ingest-secret')
/** JSON with every object's keys in order, so two configs compare by content alone. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))) : v))
check('and nothing else changes', canonical(back) === canonical(config))
check('the seal fields do not leak into the settings', !('sealed' in back) && !('sealedFormat' in back))
check('a sealed file is not mistaken for an old plain one', !read.plain && !read.lost)

const legacy = fromDisk(JSON.parse(JSON.stringify(config)), sealer)
check('an old plain file is noticed, so it can be sealed at once', legacy.plain && (legacy.config as AppConfig).platforms[0].streamKey === 'live_123_TWITCHKEY')

const elsewhere = fromDisk({ ...JSON.parse(text), sealed: Buffer.from([0, 1, 2]).toString('base64') }, sealer)
check('a file sealed on another PC still loads, without its secrets', elsewhere.lost && (elsewhere.config as AppConfig).platforms[0].streamKey === '' && (elsewhere.config as AppConfig).platforms[0].url === 'rtmp://live.twitch.tv/app')

const unprotected = toDisk(config, { ...sealer, available: () => false })
check('where Windows cannot protect anything, nothing is lost either', JSON.stringify(unprotected).includes('live_123_TWITCHKEY') && !('sealed' in unprotected))
check('the config given in is never changed', config.platforms[0].streamKey === 'live_123_TWITCHKEY' && config.settings.ingestKey === 'local-ingest-secret')

console.log(`\n${failures === 0 ? 'ALL CHECKS PASSED' : failures + ' CHECK(S) FAILED'}`)
process.exit(failures === 0 ? 0 : 1)
