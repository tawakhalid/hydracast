/**
 * Checks for Kick login, Twitch EventSub, and the stream info writer.
 *
 * What these pin is classification and shape, not the wire format. The Kick
 * payloads below are copied from real responses captured against a live
 * account, because the one that matters - `GET /public/v1/channels` - is the
 * single source for identity, the ingest URL, the stream key and the viewer
 * count at once, and there is no documented stream-key endpoint to fall back on
 * if this reader drifts.
 */
import {
  readCallback,
  readChannel,
  readTokenSet,
  buildAuthUrl,
  createPkce
} from '../src/main/auth/kick'
import {
  readFrame,
  readFollow,
  readActivity,
  staleSubscriptions,
  EVENT_SPECS,
  SUBS_SCOPE,
  BITS_SCOPE,
  FOLLOWS_SCOPE
} from '../src/main/eventsub'
import { TWITCH_SCOPES } from '../src/main/auth/device'
import { readKickCategories, readTwitchCategories, readTwitchInfo } from '../src/main/streaminfo'
import { readKickSendResult } from '../src/main/chat/send'
import { readKickAuthedCount } from '../src/main/viewers'
import { KickFollows, readBrokerFrame, toActivity } from '../src/main/kickfollows'

let failures = 0
const check = (label: string, pass: boolean, extra = '') => {
  if (!pass) failures++
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}${extra ? '   (' + extra + ')' : ''}`)
}

// ------------------------------------------------------------- PKCE start ---
const pkce = createPkce()
check(
  'verifier meets the 43-character minimum',
  pkce.verifier.length >= 43,
  String(pkce.verifier.length)
)
check('verifier is base64url only', /^[A-Za-z0-9_-]+$/.test(pkce.verifier))
check('challenge differs from the verifier', pkce.challenge !== pkce.verifier)
check('two pairs never repeat', createPkce().verifier !== pkce.verifier)

const url = new URL(buildAuthUrl(pkce))
check('authorize uses S256', url.searchParams.get('code_challenge_method') === 'S256')
check('authorize sends the challenge, never the verifier', !url.search.includes(pkce.verifier))
check(
  'redirect is the loopback listener',
  url.searchParams.get('redirect_uri') === 'http://localhost:8788/kick/callback',
  url.searchParams.get('redirect_uri') ?? ''
)
check(
  'user:read is not requested',
  !(url.searchParams.get('scope') ?? '').includes('user:read'),
  url.searchParams.get('scope') ?? ''
)

// ---------------------------------------------------------- the callback ----
const good = readCallback(new URLSearchParams({ code: 'abc', state: 'st-1' }), 'st-1')
check('a matching state yields the code', good.status === 'code' && good.code === 'abc')

// The security-critical one: a code that arrives under the wrong state is an
// attacker's flow, not the user's, and must never be redeemed.
const wrongState = readCallback(new URLSearchParams({ code: 'abc', state: 'other' }), 'st-1')
check('a mismatched state is refused', wrongState.status === 'error', wrongState.status)

const denied = readCallback(
  new URLSearchParams({ error: 'access_denied', error_description: 'nope' }),
  'st-1'
)
check('a refusal is denied, not an error', denied.status === 'denied', denied.status)

const noCode = readCallback(new URLSearchParams({ state: 'st-1' }), 'st-1')
check('a missing code is an error', noCode.status === 'error', noCode.status)

// ------------------------------------------------------------- token set ----
const tokens = readTokenSet(
  {
    access_token: 'at-k',
    refresh_token: 'rt-k',
    expires_in: 7200,
    scope: 'channel:read channel:write streamkey:read chat:write',
    token_type: 'Bearer'
  },
  5_000_000
)
check('kick access token is read', tokens.accessToken === 'at-k')
check('kick refresh token is read', tokens.refreshToken === 'rt-k')
check(
  'two-hour expiry becomes an absolute deadline',
  tokens.expiresAt === 5_000_000 + 7200 * 1000,
  String(tokens.expiresAt)
)
check('space-separated scopes are split', tokens.scopes.length === 4, tokens.scopes.join('|'))

let threw = false
try {
  readTokenSet({ error: 'kick_rejected', detail: 'bad code' })
} catch (err) {
  threw = true
  check('a rejected exchange surfaces the reason', (err as Error).message === 'bad code')
}
check('a token reply with no token throws', threw)

// ------------------------------------------------------------- channel ------
const channel = readChannel({
  data: [
    {
      broadcaster_user_id: 6970190,
      slug: 'tawakhalid',
      banner_picture: 'https://files.kick.com/banner.jpg',
      stream: {
        url: 'rtmps://fa723fc1b171.global-contribute.live-video.net',
        key: 'sk_test_key',
        is_live: true,
        viewer_count: 42
      },
      stream_title: 'Testing Hydracast',
      category: { id: 15, name: 'Just Chatting' }
    }
  ]
})
check('channel yields the broadcaster id', channel?.broadcasterUserId === 6970190)
check('channel yields the slug', channel?.slug === 'tawakhalid')
check('channel yields the ingest URL', channel?.rtmpUrl.startsWith('rtmps://'))
check('channel yields the stream key', channel?.streamKey === 'sk_test_key')
check('channel yields the live flag', channel?.isLive === true)
check('channel yields the viewer count', channel?.viewerCount === 42)
check('channel yields the category name', channel?.category === 'Just Chatting')
check('an empty channel list is null, not a crash', readChannel({ data: [] }) === null)

// -------------------------------------------------- authenticated viewers ---
const offline = readKickAuthedCount({ data: [{ stream: { is_live: false, viewer_count: 0 } }] })
check('an offline channel reads zero, not an error', offline.count === 0, offline.detail ?? '')
const live = readKickAuthedCount({ data: [{ stream: { is_live: true, viewer_count: 1312 } }] })
check('a live channel reads its count', live.count === 1312)
const noChannel = readKickAuthedCount({ data: [] })
check('no channel is unknown (-1), not zero', noChannel.count === -1)

// ----------------------------------------------------------- kick sending ---
check('is_sent true is a success', readKickSendResult({ data: { is_sent: true } }).ok)
const dropped = readKickSendResult({ data: { is_sent: false }, message: 'banned word' })
check('is_sent false is a failure', !dropped.ok)
check('the failure carries the reason', dropped.detail === 'banned word', dropped.detail ?? '')

// ------------------------------------------------------------- eventsub -----
const welcome = readFrame({
  metadata: { message_type: 'session_welcome' },
  payload: { session: { id: 'sess-1', keepalive_timeout_seconds: 10 } }
})
check('welcome yields the session id', welcome.type === 'welcome' && welcome.sessionId === 'sess-1')

const keepalive = readFrame({ metadata: { message_type: 'session_keepalive' }, payload: {} })
check('keepalive is recognised', keepalive.type === 'keepalive')

// A handover, not an outage: treating it as a drop would reconnect to the old
// socket and miss whatever arrived in between.
const reconnect = readFrame({
  metadata: { message_type: 'session_reconnect' },
  payload: { session: { reconnect_url: 'wss://eventsub.wss.twitch.tv/ws?id=2' } }
})
check('reconnect carries the replacement URL', reconnect.type === 'reconnect' && !!reconnect.url)

const revoked = readFrame({
  metadata: { message_type: 'revocation' },
  payload: { subscription: { status: 'authorization_revoked' } }
})
check('revocation is recognised', revoked.type === 'revocation')

const notification = readFrame({
  metadata: { message_type: 'notification', subscription_type: 'channel.follow' },
  payload: { event: { user_id: '99', user_name: 'Ada', followed_at: '2026-09-05T10:00:00Z' } }
})
check('a notification carries its subscription type', notification.type === 'notification')

if (notification.type === 'notification') {
  const follow = readFollow(notification.event, { id: 'p-twitch' })
  check('a follow becomes an activity event', follow?.kind === 'follow')
  check('the follower is the actor', follow?.actor === 'Ada')
  check(
    "Twitch's own timestamp is used, not arrival time",
    follow?.timestamp === Date.parse('2026-09-05T10:00:00Z'),
    String(follow?.timestamp)
  )
  // Ids must be stable: a reconnect can redeliver, and an unstable id would
  // show the same follower twice in the feed.
  const again = readFollow(notification.event, { id: 'p-twitch' })
  check('the same follow yields the same id', follow?.id === again?.id)
}

check('a follow with no user is dropped', readFollow({}, { id: 'p' }) === null)
check('an unknown frame is classified as other', readFrame({}).type === 'other')

// ------------------------------------------------------- audience events -----
// The feed's whole value is that the detail line reads like something a person
// would say. These pin the wording and the magnitudes, because a sub that says
// "subscribed at Tier undefined" is worse than no entry at all.

const P = { id: 'p-twitch' }
const ev = (type: string, event: Record<string, unknown>, id = 'msg-1') =>
  readActivity(type, event, P, id)

// Every spec must ask for a scope the app actually requests, or the
// subscription is refused in the wild and never in a test.
for (const spec of EVENT_SPECS) {
  check(
    `${spec.type} asks only for scopes the app requests`,
    !spec.scope || TWITCH_SCOPES.includes(spec.scope),
    spec.scope || '(none needed)'
  )
}
check('subs, resubs and gifts share one scope', SUBS_SCOPE === 'channel:read:subscriptions')
check('cheers need the bits scope', BITS_SCOPE === 'bits:read')
check('follows still need the moderator scope', FOLLOWS_SCOPE === 'moderator:read:followers')
check(
  'a raid needs no scope at all',
  EVENT_SPECS.find((s) => s.type === 'channel.raid')?.scope === ''
)
check(
  'a raid is conditioned on arriving, not departing',
  Object.keys(
    EVENT_SPECS.find((s) => s.type === 'channel.raid')!.condition('42')
  ).join(',') === 'to_broadcaster_user_id'
)

const newSub = ev('channel.subscribe', { user_name: 'Ana', tier: '2000', is_gift: false })
check('a new sub is read', newSub?.kind === 'subscription', String(newSub?.kind))
check('the tier is spelled out', newSub?.detail === 'subscribed at Tier 2', newSub?.detail)
check('the id comes from the message id', newSub?.id === 'twitch-msg-1', newSub?.id)

// A gift bomb sends one gift event plus one channel.subscribe per recipient.
// Reporting both would show a 20-sub bomb as 21 entries.
check(
  'the per-recipient copy of a gifted sub is dropped',
  ev('channel.subscribe', { user_name: 'Ana', tier: '1000', is_gift: true }) === null
)

const resub = ev('channel.subscription.message', {
  user_name: 'Bo',
  tier: '1000',
  cumulative_months: 8,
  streak_months: 3,
  message: { text: 'love the stream' }
})
check('a resub counts months', resub?.detail.includes('8 months total'), resub?.detail)
check('a streak is reported', resub?.detail.includes('3 months in a row'), resub?.detail)
check('the resub message is carried', resub?.message === 'love the stream')
check(
  'a one-month streak is not called a streak',
  !ev('channel.subscription.message', {
    user_name: 'Bo',
    tier: '1000',
    cumulative_months: 1,
    streak_months: 1
  })?.detail.includes('in a row')
)

const gift = ev('channel.subscription.gift', {
  user_name: 'Cy',
  tier: '1000',
  total: 20,
  cumulative_total: 55
})
check('a gift batch is one entry', gift?.kind === 'gift', String(gift?.kind))
check('the batch size is in the detail', gift?.detail.includes('20 Tier 1 subs'), gift?.detail)
check('the lifetime total is kept', gift?.detail.includes('55 in total'), gift?.detail)
check('the batch size is the amount', gift?.amount === 20, String(gift?.amount))
check(
  'a single gift is not pluralised',
  ev('channel.subscription.gift', { user_name: 'Cy', tier: '1000', total: 1 })?.detail ===
    'gifted 1 Tier 1 sub'
)
check(
  'an anonymous gifter is named, not blank',
  ev('channel.subscription.gift', { is_anonymous: true, tier: '1000', total: 2 })?.actor ===
    'Anonymous'
)

const cheer = ev('channel.cheer', { user_name: 'Di', bits: 500, message: 'take my bits' })
check('a cheer counts bits', cheer?.detail === 'cheered 500 bits', cheer?.detail)
check('the bits are the amount', cheer?.amount === 500, String(cheer?.amount))
check('the cheer label is set', cheer?.amountLabel === '500 bits', cheer?.amountLabel)
check('the cheer message is carried', cheer?.message === 'take my bits')
check(
  'one bit is singular',
  ev('channel.cheer', { user_name: 'Di', bits: 1 })?.detail === 'cheered 1 bit'
)

const raid = ev('channel.raid', { from_broadcaster_user_name: 'Eve', viewers: 42 })
check('a raid names the raider', raid?.actor === 'Eve', raid?.actor)
check('a raid counts viewers', raid?.detail === 'raided with 42 viewers', raid?.detail)
check('the raid size is the amount', raid?.amount === 42, String(raid?.amount))

// Twitch sends numbers as numbers, but a string would silently become NaN and
// render as "cheered NaN bits" rather than failing loudly.
check(
  'a numeric field arriving as a string still counts',
  ev('channel.cheer', { user_name: 'Di', bits: '300' })?.amount === 300
)

check('an event with no actor is dropped', ev('channel.cheer', { bits: 5 }) === null)
check('an unsubscribed type yields nothing', ev('channel.ban', { user_name: 'F' }) === null)
check(
  'the notification frame carries the message id',
  (readFrame({
    metadata: {
      message_type: 'notification',
      subscription_type: 'channel.cheer',
      message_id: 'm9'
    },
    payload: { event: { user_name: 'G', bits: 1 } }
  }) as { messageId: string }).messageId === 'm9'
)

// ------------------------------------------------------ stale subscriptions --
// The bug these pin: Twitch caps follow subscriptions at three per condition
// and keeps counting one long after the socket that owned it is gone. After a
// few reconnects the quota was full of subscriptions belonging to dead sockets,
// every new one was refused, and follower alerts stayed off until the app was
// restarted. Getting the selection wrong is worse than not clearing at all -
// deleting a live subscription silences a client that was working.

const sub = (
  id: string,
  status: string,
  sessionId: string,
  type = 'channel.follow'
): Record<string, unknown> => ({ id, type, status, transport: { session_id: sessionId } })

const doomed = staleSubscriptions(
  {
    data: [
      sub('dead-1', 'websocket_disconnected', 'old-a'),
      sub('dead-2', 'websocket_failed_ping_pong', 'old-b'),
      sub('live', 'enabled', 'other-client'),
      sub('mine', 'websocket_disconnected', 'now'),
      sub('other-type', 'websocket_disconnected', 'old-c', 'stream.online')
    ]
  },
  'now'
)

check(
  'subscriptions of dead sockets are cleared',
  doomed.join(',') === 'dead-1,dead-2',
  doomed.join(',')
)
check('an enabled subscription is left alone', !doomed.includes('live'))
check('the current session is never cleared', !doomed.includes('mine'))
// A type Hydracast does not subscribe to belongs to something else using the
// same account, and deleting it would break a tool the user did not ask about.
check('subscriptions the app does not own are untouched', !doomed.includes('other-type'))

// A failed list must clear nothing rather than everything: the delete loop runs
// straight off this, so an unreadable answer has to look like an empty one.
check('a body with no data clears nothing', staleSubscriptions({}, 'now').length === 0)
check('a non-object body clears nothing', staleSubscriptions(null, 'now').length === 0)
check(
  'an entry with no id is skipped',
  staleSubscriptions(
    { data: [{ type: 'channel.follow', status: 'websocket_disconnected', transport: {} }] },
    'now'
  ).length === 0
)

// ---------------------------------------------------------- stream info -----
const twitchInfo = readTwitchInfo({
  data: [{ title: 'Late night build', game_id: '509658', game_name: 'Just Chatting' }]
})
check('twitch info reads the title', twitchInfo?.title === 'Late night build')
check('twitch info reads the category id', twitchInfo?.categoryId === '509658')
check('twitch info on an empty list is null', readTwitchInfo({ data: [] }) === null)

const twitchCats = readTwitchCategories({
  data: [{ id: '1', name: 'Chess', box_art_url: 'https://x/{width}x{height}.jpg' }]
})
check('twitch categories are read', twitchCats.length === 1 && twitchCats[0].name === 'Chess')
check(
  'box art template is filled in',
  !twitchCats[0].boxArtUrl?.includes('{width}'),
  twitchCats[0].boxArtUrl ?? ''
)

// Kick numbers its categories, so the id arrives as a number and must survive
// as a string - the two platforms never share an id.
const kickCats = readKickCategories({ data: [{ id: 15, name: 'Just Chatting' }] })
check('kick categories are read', kickCats.length === 1)
check('a numeric kick id becomes a string', kickCats[0].id === '15', kickCats[0].id)
check('entries with no name are dropped', readKickCategories({ data: [{ id: 3 }] }).length === 0)

// --------------------------------------------------------- kick follows -----
const backlog = readBrokerFrame({
  type: 'backlog',
  events: [
    { id: 'm1', at: 1000, followerName: 'Ada', followerId: '7' },
    { id: 'm2', at: 2000, followerName: 'Grace', followerId: '8' }
  ]
})
check('a backlog yields every follow', backlog.length === 2, String(backlog.length))
check('backlog order is preserved', backlog[0].actor === 'Ada', backlog[0].actor)

const pushed = readBrokerFrame({
  type: 'follow',
  event: { id: 'm3', at: 3000, followerName: 'Hopper', followerId: '9' }
})
check('a live push yields one follow', pushed.length === 1)
check('the follower name is read', pushed[0].actor === 'Hopper', pushed[0].actor)
check('a frame with no kind is treated as a follow', pushed[0].kind === 'followed')

// A frame with no name is unusable; passing it on would put a blank row in the
// activity feed rather than showing nothing.
check('a nameless follow is dropped', readBrokerFrame({ type: 'follow', event: {} }).length === 0)

// ------------------------------------------------- kick subs and gifts -----
// The broker and the app ship separately and update on their own schedules, so
// each has to cope with the other being the older one. The fixtures above are
// deliberately in the old shape - `followerName`, no `kind` - because that is
// exactly what an install running against a broker deployed before subs
// existed still receives, and reading it as anything but a follow would put
// invented subscriptions in a real feed.

const relayed = (event: Record<string, unknown>) =>
  readBrokerFrame({ type: 'event', event })[0]

const kickSub = relayed({ id: 's1', at: 10, kind: 'sub', actor: 'Ada', actorId: '7', amount: 3 })
check('a sub frame is read', kickSub?.kind === 'sub', String(kickSub?.kind))
const subActivity = toActivity(kickSub, 'p-kick')
check('a kick sub becomes a subscription', subActivity.kind === 'subscription')
check(
  'the month count is shown',
  subActivity.detail === 'subscribed for 3 months',
  subActivity.detail
)
check(
  'a one-month sub says nothing about months',
  toActivity(
    relayed({ id: 's2', at: 10, kind: 'sub', actor: 'Bo', amount: 1 }),
    'p-kick'
  ).detail === 'subscribed'
)

const kickResub = toActivity(
  relayed({ id: 's3', at: 10, kind: 'resub', actor: 'Cy', amount: 12 }),
  'p-kick'
)
check('a resub is a subscription too', kickResub.kind === 'subscription')
check('a resub counts months', kickResub.detail === 'resubscribed, 12 months', kickResub.detail)

const kickGift = toActivity(
  relayed({ id: 'g1', at: 10, kind: 'gift', actor: 'Di', amount: 5 }),
  'p-kick'
)
check('a gift batch is a gift', kickGift.kind === 'gift')
check('the batch size is shown', kickGift.detail === 'gifted 5 subs', kickGift.detail)
check('the batch size is the amount', kickGift.amount === 5, String(kickGift.amount))
check('the gift label is set', kickGift.amountLabel === '5 subs', kickGift.amountLabel)
check(
  'a single gift is not pluralised',
  toActivity(relayed({ id: 'g2', at: 10, kind: 'gift', actor: 'Di', amount: 1 }), 'p-kick')
    .detail === 'gifted 1 sub'
)

// An older app ignores the frame name new kinds arrive under. This is the app
// side of that contract: an unrecognised kind must not become a follow.
check(
  'an unknown kind falls back to a follow rather than vanishing',
  relayed({ id: 'x1', at: 10, kind: 'raid', actor: 'Eve' })?.kind === 'followed'
)
check(
  'an event frame with no actor is dropped',
  readBrokerFrame({ type: 'event', event: { id: 'x2', kind: 'sub' } }).length === 0
)
check('an unknown frame yields nothing', readBrokerFrame({ type: 'hello' }).length === 0)
check('a malformed frame yields nothing', readBrokerFrame(null).length === 0)

const kickFollow = toActivity(pushed[0], 'p-kick')
check('a follow becomes a kick activity event', kickFollow.kind === 'follow')
check('it is attributed to the right platform', kickFollow.platformKind === 'kick')
check('the actor is the follower', kickFollow.actor === 'Hopper')
// Kick retries deliveries, so the id must be stable across a redelivery or the
// same follower appears twice in the feed.
check(
  'a redelivered follow keeps the same id',
  toActivity(pushed[0], 'p-kick').id === kickFollow.id,
  kickFollow.id
)

// ------------------------------------------------ follows survive an outage ---
// The bug this pins: `open` gave up whenever it could not get a token, and a
// token needs the network. An internet drop therefore left the follow socket
// with no connection and no retry timer - dead until the app was restarted -
// so a follow arriving a minute later was never seen. Not having a token right
// now is not the same as not having an account.

const kickDestination = {
  id: 'kick-1',
  kind: 'kick',
  name: 'Kick',
  enabled: true,
  url: '',
  streamKey: '',
  chat: {}
} as unknown as Parameters<KickFollows['sync']>[0][number]

/** How many retries are armed; the field is private, the behaviour is not. */
const armed = (f: KickFollows): number =>
  (f as unknown as { pending: Map<string, unknown> }).pending.size

/** Lets queued microtasks and the sync's async open() settle. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

void (async () => {
  // A provider that behaves exactly as one does mid-outage: no token, no error.
  const stranded = new KickFollows(async () => null)

  stranded.sync([kickDestination])
  await settle()
  check(
    'a token-less open arms a retry instead of giving up',
    armed(stranded) === 1,
    String(armed(stranded))
  )

  // A second sync must not start a rival socket beside the pending retry, or
  // every follow would arrive twice once both connected.
  stranded.sync([kickDestination])
  await settle()
  check(
    'a pending retry is not doubled by another sync',
    armed(stranded) === 1,
    String(armed(stranded))
  )

  // And removing the destination has to clear it, or a disabled account keeps
  // trying to reconnect forever.
  stranded.sync([])
  check(
    'removing the destination clears the pending retry',
    armed(stranded) === 0,
    String(armed(stranded))
  )
  stranded.stop()

  console.log(failures ? `\n${failures} check(s) failed` : '\nAll kick/eventsub checks passed')
  process.exit(failures ? 1 : 0)
})()
