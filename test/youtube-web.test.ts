/**
 * The keyless YouTube chat reader. The CAPTURED actions are real
 * get_live_chat items taken from two public 24/7 streams on 2026-12-22, kept
 * verbatim in shape but trimmed to the fields the parser reads, with viewer
 * names and message text replaced. Super Chats, stickers and memberships did
 * not come up during the capture, so those are built from YouTube's field
 * names and marked as such - re-capture them when one is seen.
 */
import {
  channelLiveUrl,
  extractVideoId,
  findLiveVideoId,
  isChannelId,
  nextContinuation,
  parseActions,
  readChatPage
} from '../src/main/chat/youtube-web'

let failures = 0
const check = (label: string, pass: boolean, extra = '') => {
  if (!pass) failures++
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}${extra ? '   (' + extra + ')' : ''}`)
}

// --- identifying the channel and the video ---------------------------------

check('bare video id', extractVideoId('4t4AQ15yj1M') === '4t4AQ15yj1M')
check('watch URL', extractVideoId('https://www.youtube.com/watch?v=4t4AQ15yj1M&t=3') === '4t4AQ15yj1M')
check('live URL', extractVideoId('https://youtube.com/live/4t4AQ15yj1M?si=x') === '4t4AQ15yj1M')
check('youtu.be link', extractVideoId('https://youtu.be/4t4AQ15yj1M') === '4t4AQ15yj1M')
check('not a video', extractVideoId('hello world') === null)

const UC = 'UCSJ4gkVC6NrvII8umztf0Ow'
check('UC id is a channel id', isChannelId(UC))
check('handle is not a channel id', !isChannelId('@fragpartygame'))
check('UC id', channelLiveUrl(UC) === `https://www.youtube.com/channel/${UC}/live`)
check('handle', channelLiveUrl('@fragpartygame') === 'https://www.youtube.com/@fragpartygame/live')
check('handle without @', channelLiveUrl('fragpartygame') === 'https://www.youtube.com/@fragpartygame/live')
check(
  'channel URL',
  channelLiveUrl(`https://www.youtube.com/channel/${UC}/`) === `https://www.youtube.com/channel/${UC}/live`
)
check(
  'handle URL with a tab',
  channelLiveUrl('https://www.youtube.com/@fragpartygame/streams') ===
    'https://www.youtube.com/@fragpartygame/live'
)
check('empty', channelLiveUrl('  ') === null)

// The /live page markers, as they appear on a live, a scheduled and an offline channel.
const endpoint = '"currentVideoEndpoint":{"clickTrackingParams":"x","commandMetadata":{"webCommandMetadata":{"url":"/watch?v=4t4AQ15yj1M"'
check('live page names the video', findLiveVideoId(`${endpoint} ... "isLive":true`) === '4t4AQ15yj1M')
check('scheduled stream is not live yet', findLiveVideoId(`${endpoint} ... "isUpcoming":true`) === null)
check('offline channel home page', findLiveVideoId('<html>"isLive":false</html>') === null)

// --- the chat popout --------------------------------------------------------

const initial = {
  contents: {
    liveChatRenderer: {
      continuations: [{ invalidationContinuationData: { timeoutMs: 10000, continuation: 'TOP' } }],
      header: {
        liveChatHeaderRenderer: {
          viewSelector: {
            sortFilterSubMenuRenderer: {
              subMenuItems: [
                { title: 'Top chat', selected: true, continuation: { reloadContinuationData: { continuation: 'TOP' } } },
                { title: 'Live chat', selected: false, continuation: { reloadContinuationData: { continuation: 'LIVE' } } }
              ]
            }
          }
        }
      }
    }
  }
}
const popout =
  '<script>ytcfg.set({"INNERTUBE_CONTEXT_CLIENT_VERSION":"2.20261217.11.00"});</script>' +
  `<script>window["ytInitialData"] = ${JSON.stringify(initial)};</script>`
const page = readChatPage(popout)
check('client version read', typeof page !== 'string' && page.clientVersion === '2.20261217.11.00')
check('"Live chat" chosen over "Top chat"', typeof page !== 'string' && page.continuation === 'LIVE')
check('no chat data is reported', typeof readChatPage('<html>"INNERTUBE_CONTEXT_CLIENT_VERSION":"2.1"</html>') === 'string')

check(
  'invalidation continuation',
  nextContinuation([{ invalidationContinuationData: { timeoutMs: 10000, continuation: 'A' } }])?.continuation === 'A'
)
check('timed continuation wait', nextContinuation([{ timedContinuationData: { timeoutMs: 4321, continuation: 'B' } }])?.timeoutMs === 4321)
check('chat closed', nextContinuation(undefined) === null)

// --- captured actions -------------------------------------------------------

const CAPTURED = [
  {
    "addChatItemAction": {
      "item": {
        "liveChatTextMessageRenderer": {
          "message": {
            "runs": [
              {
                "text": "first message"
              }
            ]
          },
          "authorName": {
            "simpleText": "@viewer_one"
          },
          "id": "ChwKGkNOZUs0T1dzNVpnREZVV0FMUWtkTWpBekpB",
          "timestampUsec": "1797885334663490"
        }
      }
    }
  },
  {
    "addChatItemAction": {
      "item": {
        "liveChatTextMessageRenderer": {
          "message": {
            "runs": [
              {
                "text": "music on "
              },
              {
                "emoji": {
                  "emojiId": "🎧",
                  "shortcuts": [
                    ":headphone:",
                    ":headphones:"
                  ]
                }
              },
              {
                "emoji": {
                  "emojiId": "🕯",
                  "shortcuts": [
                    ":candle:"
                  ]
                }
              }
            ]
          },
          "authorName": {
            "simpleText": "@viewer-two"
          },
          "id": "ChwKGkNJZUkyLXFzNVpnREZVakF3Z1Fkc3pZTF9n",
          "timestampUsec": "1797885345066887"
        }
      }
    }
  },
  {
    "addChatItemAction": {
      "item": {
        "liveChatTextMessageRenderer": {
          "message": {
            "runs": [
              {
                "text": "Follow live "
              },
              {
                "emoji": {
                  "emojiId": "➡",
                  "shortcuts": [
                    ":right_arrow:",
                    ":arrow_right:"
                  ]
                }
              },
              {
                "text": " "
              },
              {
                "text": "https://example.com/story"
              }
            ]
          },
          "authorName": {
            "simpleText": "@SomeChannel"
          },
          "id": "ChwKGkNMSEtqUC1BNVpnREZRMHUxZ0FkNXowUll3",
          "timestampUsec": "1797873576659078",
          "authorBadges": [
            {
              "liveChatAuthorBadgeRenderer": {
                "icon": {
                  "iconType": "VERIFIED"
                },
                "tooltip": "Verified"
              }
            },
            {
              "liveChatAuthorBadgeRenderer": {
                "icon": {
                  "iconType": "OWNER"
                },
                "tooltip": "Owner"
              }
            }
          ]
        }
      }
    }
  },
  {
    "addChatItemAction": {
      "item": {
        "liveChatModeChangeMessageRenderer": {
          "id": "ChwKGkNMZUQ3LXpfNUpnREZmMlBMUWtkaHo0SllB",
          "timestampUsec": "1797873269993766",
          "icon": {
            "iconType": "TAB_SUBSCRIPTIONS"
          },
          "text": {
            "runs": [
              {
                "text": "@SomeChannel",
                "bold": true
              },
              {
                "text": " turned on subscribers-only mode",
                "bold": true
              }
            ]
          },
          "subtext": {
            "runs": [
              {
                "text": "Only channel subscribers of ",
                "italics": true
              },
              {
                "text": "1 minute",
                "italics": true
              },
              {
                "text": " or longer can send messages",
                "italics": true
              }
            ]
          }
        }
      }
    }
  },
  {
    "addChatItemAction": {
      "item": {
        "liveChatPlaceholderItemRenderer": {
          "id": "ChwKGkNLQzU0Yi1yNVpnREZmVUgxZ0FkdGpzRVp3",
          "timestampUsec": "1797884986552991"
        }
      }
    }
  },
  {
    "addChatItemAction": {
      "item": {
        "liveChatViewerEngagementMessageRenderer": {
          "id": "CjEKL0NPTU1VTklUWV9HVUlERUxJTkVTX1ZFTTIwMjYvMTIvMjEtMTI6NTA6MDMuMDcz",
          "timestampUsec": "1797886203073988",
          "icon": {
            "iconType": "YOUTUBE_ROUND"
          },
          "message": {
            "runs": [
              {
                "text": "Welcome to live chat! Remember to guard your privacy and abide by our community guidelines."
              }
            ]
          }
        }
      }
    }
  },
  {
    "removeChatItemAction": {
      "targetItemId": "ChwKGkNQdTY1SktYNVpnREZSOWFxd0lkOEs4cjZB"
    }
  }
]

const parsed = parseActions(CAPTURED, 'yt1')
check('only the three chat messages become messages', parsed.messages.length === 3, `got ${parsed.messages.length}`)
check('notices, placeholders and deletions are skipped', parsed.activity.length === 0)

const [plain, emoji, owner] = parsed.messages
check('author without the @', plain?.author === 'viewer_one', plain?.author)
check('text', plain?.message === 'first message')
check('timestamp from timestampUsec', plain?.timestamp === 1797885334663, String(plain?.timestamp))
check('platform', plain?.platformKind === 'youtube' && plain?.platformId === 'yt1')
check('id kept for de-duplication', plain?.id === 'ChwKGkNOZUs0T1dzNVpnREZVV0FMUWtkTWpBekpB')
check('plain viewer has no badges', plain?.badges.length === 0 && !plain.isOwner && !plain.isModerator)
check('unicode emoji kept as characters', emoji?.message === 'music on 🎧🕯', emoji?.message)
check('text, emoji and link joined', owner?.message === 'Follow live ➡ https://example.com/story', owner?.message)
check('owner badge', !!owner?.isOwner && owner.badges.includes('owner'))
check('verified badge', !!owner?.badges.includes('verified'))

// --- paid and membership items (field names, not captured) -------------------

const paid = parseActions(
  [
    {
      addChatItemAction: {
        item: {
          liveChatPaidMessageRenderer: {
            id: 'p1',
            timestampUsec: '1797885334663490',
            authorName: { simpleText: '@fan' },
            purchaseAmountText: { simpleText: '$5.00' },
            message: { runs: [{ text: 'great stream' }] }
          }
        }
      }
    },
    {
      addChatItemAction: {
        item: {
          liveChatMembershipItemRenderer: {
            id: 'm1',
            authorName: { simpleText: '@fan' },
            headerSubtext: { runs: [{ text: 'Welcome to ' }, { text: 'Frag Party' }, { text: '!' }] }
          }
        }
      }
    },
    {
      addChatItemAction: {
        item: {
          liveChatMembershipItemRenderer: {
            id: 'm2',
            authorName: { simpleText: '@fan' },
            headerPrimaryText: { runs: [{ text: 'Member for ' }, { text: '6' }, { text: ' months' }] },
            message: { runs: [{ text: 'half a year' }] }
          }
        }
      }
    },
    {
      addChatItemAction: {
        item: {
          liveChatSponsorshipsGiftPurchaseAnnouncementRenderer: {
            id: 'g1',
            header: {
              liveChatSponsorshipsHeaderRenderer: {
                authorName: { simpleText: '@generous' },
                primaryText: { runs: [{ text: 'Gifted ' }, { text: '5' }, { text: ' Frag Party memberships' }] }
              }
            }
          }
        }
      }
    },
    {
      addChatItemAction: {
        item: {
          liveChatTextMessageRenderer: {
            id: 'mod1',
            authorName: { simpleText: '@helper' },
            message: { runs: [{ text: 'be nice' }] },
            authorBadges: [{ liveChatAuthorBadgeRenderer: { icon: { iconType: 'MODERATOR' }, tooltip: 'Moderator' } }]
          }
        }
      }
    },
    {
      addChatItemAction: {
        item: {
          liveChatTextMessageRenderer: {
            id: 'mem1',
            authorName: { simpleText: '@regular' },
            message: { runs: [{ text: 'hi' }, { emoji: { emojiId: 'UCxx/abc', isCustomEmoji: true, shortcuts: [':wave:'] } }] },
            authorBadges: [{ liveChatAuthorBadgeRenderer: { customThumbnail: {}, tooltip: 'Member (6 months)' } }]
          }
        }
      }
    }
  ],
  'yt1'
)
const [sc, joined, milestone, gift] = paid.activity
check('Super Chat is a donation', sc?.kind === 'donation' && sc.amountLabel === '$5.00' && sc.message === 'great stream', sc?.detail)
check('new member', joined?.kind === 'subscription' && joined.detail === 'became a member', joined?.detail)
check('member milestone', milestone?.amountLabel === '6 months' && milestone.message === 'half a year', milestone?.detail)
check('gifted memberships', gift?.kind === 'gift' && gift.actor === 'generous' && gift.amountLabel === '5 gifts', gift?.detail)
const [mod, member] = paid.messages
check('moderator badge', !!mod?.isModerator && mod.badges.includes('moderator'))
check('member badge', !!member?.isSubscriber && member.badges.includes('member'))
check('custom emoji as its shortcut', member?.message === 'hi:wave:', member?.message)

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
