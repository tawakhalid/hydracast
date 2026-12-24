/**
 * YouTube login: the Google consent URL, the loopback redirect, token replies,
 * and the readers for channel, stream key and live chat.
 *
 * Unlike the Kick payloads, the API replies below are written from Google's
 * published reference, not captured from an account - replace them with real
 * captures once a connected account has produced some.
 */
import { createPkce } from '../src/main/auth/kick'
import {
  buildAuthUrl,
  checkClient,
  fetchIngest,
  openCallback,
  readActiveChat,
  readBoundStreamId,
  readCallback,
  readChannel,
  readStream,
  readTokenSet,
  YOUTUBE_SCOPE
} from '../src/main/auth/google'
import { RefreshError } from '../src/main/auth/broker'

let failures = 0
const check = (label: string, pass: boolean, extra = '') => {
  if (!pass) failures++
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}${extra ? '   (' + extra + ')' : ''}`)
}

const client = { clientId: '123-abc.apps.googleusercontent.com', clientSecret: 'GOCSPX-x' }

async function main(): Promise<void> {
  // --- the pasted client --------------------------------------------------
  check('a full client passes', checkClient(client) === '')
  check('a missing secret is named', checkClient({ clientId: client.clientId }) !== '')
  check('an API key pasted as the client id is caught', checkClient({ clientId: 'AIzaSyB', clientSecret: 'x' }).includes('.apps.googleusercontent.com'))

  // --- consent URL --------------------------------------------------------
  const pkce = createPkce()
  const url = new URL(buildAuthUrl(client, 'http://127.0.0.1:5555/youtube/callback', pkce))
  const q = url.searchParams
  check('goes to Google', url.origin === 'https://accounts.google.com')
  check('carries the client id', q.get('client_id') === client.clientId)
  check('never carries the secret', !url.toString().includes('GOCSPX'))
  check('asks for the one scope', q.get('scope') === YOUTUBE_SCOPE)
  check('PKCE S256', q.get('code_challenge') === pkce.challenge && q.get('code_challenge_method') === 'S256')
  check('offline access, so a refresh token comes back', q.get('access_type') === 'offline' && q.get('prompt') === 'consent')
  check('state', q.get('state') === pkce.state)

  // --- redirect classification -------------------------------------------
  const ok = readCallback(new URLSearchParams({ code: 'c1', state: 's' }), 's')
  check('code accepted', ok.status === 'code' && ok.code === 'c1')
  check('state mismatch refused', readCallback(new URLSearchParams({ code: 'c1', state: 'evil' }), 's').status === 'error')
  check('denial', readCallback(new URLSearchParams({ error: 'access_denied', state: 's' }), 's').status === 'denied')

  // --- the loopback listener, over a real socket ---------------------------
  const listener = await openCallback('st8')
  check('redirect uri is loopback with a real port', /^http:\/\/127\.0\.0\.1:\d+\/youtube\/callback$/.test(listener.redirectUri), listener.redirectUri)
  const stray = await fetch(listener.redirectUri.replace('/youtube/callback', '/favicon.ico'))
  check('other paths 404 and do not end the wait', stray.status === 404)
  const page = await fetch(`${listener.redirectUri}?code=abc&state=st8`)
  const outcome = await listener.result
  check('the redirect delivers the code', outcome.status === 'code' && outcome.code === 'abc')
  check('and tells the browser it worked', (await page.text()).includes('YouTube connected'))
  const second = await openCallback('x')
  second.cancel()
  check('cancel ends the wait', (await second.result).status === 'error')

  // --- token replies ------------------------------------------------------
  const now = 1_000_000
  const t = readTokenSet({ access_token: 'ya29', refresh_token: '1//r', expires_in: 3599, scope: YOUTUBE_SCOPE }, now)
  check('token read', t.accessToken === 'ya29' && t.refreshToken === '1//r' && t.expiresAt === now + 3_599_000)
  const refreshed = readTokenSet({ access_token: 'ya29b', expires_in: 3599 }, now)
  check('a refresh brings no new refresh token', refreshed.refreshToken === '')
  let refused: unknown = null
  try {
    readTokenSet({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' })
  } catch (err) {
    refused = err
  }
  check('invalid_grant is a fatal refusal', refused instanceof RefreshError && !(refused as RefreshError).retryable)

  // --- API readers --------------------------------------------------------
  const channel = readChannel({
    items: [
      {
        id: 'UCabcdefghijklmnopqrstuv',
        snippet: {
          title: 'Frag Party',
          customUrl: '@fragpartygame',
          thumbnails: { default: { url: 'https://yt3.ggpht.com/a.jpg' } }
        }
      }
    ]
  })
  check('channel id is the user id', channel?.userId === 'UCabcdefghijklmnopqrstuv')
  check('handle without @ is the login', channel?.login === 'fragpartygame')
  check('title is the display name', channel?.displayName === 'Frag Party')
  check('no channel', readChannel({ items: [] }) === null)

  const stream = {
    id: 'stream1',
    snippet: { title: 'HydraCast' },
    cdn: { ingestionInfo: { streamName: 'abcd-efgh-ijkl-mnop-qrst', ingestionAddress: 'rtmp://a.rtmp.youtube.com/live2' } }
  }
  check('stream key read', readStream(stream)?.streamKey === 'abcd-efgh-ijkl-mnop-qrst' && readStream(stream)?.name === 'HydraCast')
  check('bound stream id', readBoundStreamId({ items: [{ contentDetails: {} }, { contentDetails: { boundStreamId: 'stream1' } }] }) === 'stream1')
  check('live chat id', readActiveChat({ items: [{ id: 'vid12345678', snippet: { liveChatId: 'Cg0KC' } }] }).liveChatId === 'Cg0KC')
  check('not live', readActiveChat({ items: [] }).liveChatId === '')

  // --- which key: the dashboard's, else the only/first one ------------------
  const realFetch = globalThis.fetch
  const calls: string[] = []
  const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200 })
  const other = { ...stream, id: 'stream0', snippet: { title: 'Old key' }, cdn: { ingestionInfo: { streamName: 'old-key' } } }
  globalThis.fetch = (async (input: string | URL) => {
    const u = String(input)
    calls.push(u)
    if (u.includes('/liveBroadcasts')) return reply({ items: [{ contentDetails: { boundStreamId: 'stream1' } }] })
    if (u.includes('id=stream1')) return reply({ items: [stream] })
    return reply({ items: [other, stream] })
  }) as typeof fetch
  const bound = await fetchIngest('tok')
  check('the dashboard-bound key wins over the others', bound.streamKey === 'abcd-efgh-ijkl-mnop-qrst' && bound.bound)
  check('authorised by the token, not a key', !calls.some((c) => c.includes('key=')))

  globalThis.fetch = (async (input: string | URL) => {
    const u = String(input)
    if (u.includes('/liveBroadcasts')) return reply({ items: [] })
    return reply({ items: [stream] })
  }) as typeof fetch
  const unbound = await fetchIngest('tok')
  check('with no dashboard broadcast, the channel key is used', unbound.streamKey === 'abcd-efgh-ijkl-mnop-qrst' && !unbound.bound)

  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ error: { message: 'x', errors: [{ reason: 'liveStreamingNotEnabled' }] } }), { status: 403 })) as typeof fetch
  let notEnabled = ''
  try {
    await fetchIngest('tok')
  } catch (err) {
    notEnabled = (err as Error).message
  }
  check('live streaming not enabled is said plainly', notEnabled === 'Live streaming is not enabled on this channel', notEnabled)
  globalThis.fetch = realFetch

  console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`)
  process.exit(failures === 0 ? 0 : 1)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
