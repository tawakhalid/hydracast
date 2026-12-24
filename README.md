# Hydracast

[![Release](https://img.shields.io/github/v/release/tawakhalid/hydracast?style=flat-square)](https://github.com/tawakhalid/hydracast/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/tawakhalid/hydracast/total?style=flat-square)](https://github.com/tawakhalid/hydracast/releases)

**Free to use. No subscription, no bitrate tax.**

One stream in, many streams out. Build the stream inside Hydracast from scenes and sources, or
feed it one from Streamlabs or OBS, and Hydracast fans it out to Twitch, YouTube, Kick, Facebook,
Trovo, TikTok or any custom RTMP endpoint - each destination with its own stream key, its own
video bitrate, and its own on/off switch. Live latency, health and viewer count per platform, a
local preview, and every platform's chat merged into one timestamped feed.

```
Built-in studio ─┐
                 ├─▶ rtmp://localhost:1935/live ─▶ Hydracast ─┬─▶ Twitch    (passthrough)
Streamlabs / OBS ┘                                            ├─▶ YouTube   (re-encode 4500k)
                                                              └─▶ Kick      (re-encode 6000k)
```

---

## Download

Grab the latest build from the [**Releases**](https://github.com/tawakhalid/hydracast/releases/latest) page:

| File | What it is |
| --- | --- |
| `Hydracast-Setup-<version>.exe` | Windows installer - pick your folder, adds a Start Menu and desktop shortcut |
| `Hydracast-Portable-<version>.exe` | Single portable executable, no install |

Windows 10/11, 64-bit. ffmpeg is bundled - nothing else to install.

Windows SmartScreen will warn on first run because the build is not code-signed (a signing
certificate costs money; this app does not take any). Click **More info -> Run anyway**.

---

## Building from source

```bash
npm install
```

```bash
npm run dev
```

Build a distributable Windows installer:

```bash
npm run dist
```

The installer lands in `release/`. `npm run dist:portable` produces a single portable `.exe`
instead.

---

## The built-in studio

Hydracast can produce the stream itself, so Streamlabs or OBS is optional. The **Scenes & sources**
panel under the preview holds three docks:

- **Scenes** - named layouts you switch between with a click, live or not.
- **Sources** - what is in the selected scene, front-most first. Drag a row to change what is in
  front of what. Each can be hidden, locked, fitted to the canvas or removed, and grouped into
  **folders**: drop a source on a folder to put it in, and hiding, locking or dragging the folder
  does the same to everything inside. Removing a folder leaves its sources in the scene.
- **Audio mixer** - press **+** to tick which output devices (what the PC plays) and which inputs
  (microphones, line in) are on the mixer; anything not ticked is not in the stream. Each strip has
  a meter, a fader, a mute and, under the sliders button, its device, boost, balance, mono
  downmix, sync offset, monitoring, noise suppression (inputs), a noise gate and a compressor. A
  media file playing in the live scene gets a strip of its own.

Above the docks is the **Live / Studio** switch. In *Live* every change is on air as you make it.
In *Studio* the same scenes and sources are edited as a private copy - the preview shows that copy,
with the real feed in a small monitor in the corner - and nothing reaches the audience until **Push
to live**. **Discard** starts over from what is on air. The mixer is always live in both modes.

Sources are added from a grouped list, and every one opens a properties dialog (double-click it)
with the settings below.

| Group | Source | Settings |
| --- | --- | --- |
| **Captures** | Game capture | Mode: *Auto*, *Capture any fullscreen application*, *Capture specific window* |
| | Display capture | Which monitor |
| | Window capture | Which window - followed as it moves, resizes or reopens |
| | Video capture device | Device, resolution, frame rate, flip |
| **Media** | Media file | File, loop, restart when shown, show nothing when it ends, speed, volume, mute, flip |
| | Image | File, flip |
| | Image slide show | Images, time per slide, fade or cut, transition speed, loop, randomise, hide after the last slide |
| **Text & drawings** | Text | Text or a file to read it from (optionally only its last lines), font, bold, italic, alignment, vertical alignment, uppercase, colour, gradient, outline, background |
| | Color block | Colour |
| **Widgets** | Alert box | Opens the alert studio - see below |
| | Chat box | Text size, hide-after, platform names, text style |
| | Event list | The same, for follows, subs, gifts, cheers and raids |
| | Viewer count | Prefix, text style |
| | Stream label | Uptime, clock, or latest follower / subscriber / gifter / cheer / tip / raid |
| **Advanced** | Browser source | URL, width, height, frame rate, custom CSS, reload when its scene goes on air, mute |
| | Scene | Another scene, nested |
| | Folder | Groups sources in the list |

**Essentials** at the top of the list repeats the ones most streams start with. Every source also
has an opacity, a transform, a blending mode and filters (see below), and a source that already exists in another scene can be reused from the *Source*
menu when adding one of the same kind.

The widgets are drawn by Hydracast from the chat, activity and viewer data it already reads from
Twitch, YouTube and Kick, so they need no Streamlabs account. To use Streamlabs' or StreamElements'
own alert box and overlays instead, paste the widget URL into a **Browser source**.

Game capture follows whichever window covers a whole monitor. *Auto* keeps hold of a game once it
has found it, so tabbing out to read chat does not blank the stream; *Capture any fullscreen
application* lets go as soon as the game stops being fullscreen.

Arrange sources directly on the preview: drag to move, drag a corner to resize or an edge to
stretch one side, drag the round handle above the box to rotate (Shift for steps of 15 degrees),
arrow keys to nudge (Shift for 10 px), Delete to remove, double-click for properties. A dragged
source snaps to the canvas edges and centre lines; hold Ctrl to place it freely. **Hold Alt or
Ctrl and drag a handle to crop**: the picture stays where it is and the edge closes in over it,
the outline turning green while it does. The selection outline is never part of the stream.

**Right-click** a source, on the preview or in the list, for everything else:

| Menu | What it does |
| --- | --- |
| **Transform** | Edit transform (Ctrl+E), reset (Ctrl+R), fit to screen (Ctrl+F), stretch to screen (Ctrl+S), centre (Ctrl+D), centre on one axis, flip, rotate by quarter turns |
| **Order** | To the front, forward, backward, to the back |
| Group / ungroup | Into a new folder, or out of the one it is in |
| Copy, Paste, Duplicate | Ctrl+C / Ctrl+V; a copy can be pasted into another scene, and a folder is copied with what is in it |
| Rename, Remove | F2 and Delete |
| **Filters** | The filters dialog, plus copying one source's filters to another |
| **Blending mode** | Normal, add, screen, multiply, overlay, lighten, darken, difference |
| Hide, Lock, Properties | As the buttons in the list |
| Undo, Redo | Ctrl+Z / Ctrl+Y, a hundred steps back. In Studio mode it undoes the draft and never what is on air |

Right-clicking a scene offers rename, duplicate, move up or down, export as a pack and remove;
right-clicking empty space offers add, paste and undo.

**Edit transform** sets position, size, rotation, crop on each side, flip, blending mode and
opacity by number, and *Stretch to fill the box*, which lets a picture take the box's shape
instead of keeping its own. It opens to one side so the preview stays in view, and applies as you
type.

**Filters** are applied to a source in order, top to bottom:

| Filter | Settings |
| --- | --- |
| Colour correction | Brightness, contrast, saturation, hue shift |
| Chroma key | Key colour, similarity, smoothness, spill reduction - for a green or blue screen |
| Shape mask | Rounded corners or a circle, the usual webcam frame |
| Drop shadow | Colour, softness, offset; under a shape mask it follows the mask |
| Blur | Radius |
| Scroll | Speed across and down, wrapping at the source's own edges, for tickers |

A source with filters shows an **fx** tag in the list; click it to open them.

**Selecting several sources.** Shift- or Ctrl-click sources on the preview, Ctrl-click or
Shift-click rows in the list, or press Ctrl+A. Dragging one of them moves them all, the arrow keys
nudge them all, and right-clicking one offers what makes sense for a group: fit, centre, flip,
group into a folder, copy, duplicate, remove, hide, lock.

**Scene collections.** The picker at the top of **Scenes** switches between whole sets of scenes -
one for each game, or one for streaming and one for recording. The button beside it makes a new
collection, duplicates the one in use, renames or removes it. Switching changes what is on air.

**Importing from Streamlabs.** The button beside the collection picker, or an empty scene's
**Import from Streamlabs**, brings a Streamlabs Desktop scene collection over as a collection of
its own. Hydracast finds the collections Streamlabs keeps on this PC by itself - Streamlabs need
not be open, and nothing in it is changed - or you can choose a collection file copied from
another PC (`%APPDATA%\slobs-client\SceneCollections`). What comes over:

| From Streamlabs | In Hydracast |
| --- | --- |
| Scenes, their order, folders, hidden and locked | The same; a folder inside a folder joins the outer one |
| Position, scale, crop, rotation, blending | The same place on the canvas, fitted to your canvas size |
| Media, image, slide show, colour, text, browser, scene sources | The matching source, with its settings |
| Game, window and display capture, video capture device | The matching capture; a window is found again by its title, a display and a camera are yours to pick |
| Stream labels | A stream label of the same kind |
| Alert box, chat box and other widgets | The same widget page as a browser source - or, if you tick it, Hydracast's own alert box, chat box, event list and viewer count |
| Chroma key, colour correction, crop and scroll filters | The matching filter |
| Desktop audio and microphones, with gain, noise gate, compressor | Mixer channels |
| The scene transition, stinger video included | The transition |

The videos and pictures a collection uses are copied into Hydracast's own folder, so the scenes
go on working if Streamlabs is uninstalled. Anything with no equivalent - a VLC source, a LUT
filter - is listed when the import finishes, along with what needs a look, such as a font to
install. A window, game or video takes its final size the first time its scene is shown, once
Hydracast has seen how big it is.

**Projectors.** Right-click the preview and choose **Projector** to show what is on air in a
window of its own or fullscreen on any monitor - for a second screen, or a window another
program can share. In Studio mode the preview can be projected too. Escape or a double-click
closes a fullscreen projector.

**Interact.** Right-click a browser source and choose **Interact** to click and type into the
page behind it - to log in to an overlay, press play, or dismiss a banner.

## Recording, replays and hotkeys

Beside **Go live** are **Rec** and **Replay**. Both work with or without a broadcast, and with
the built-in studio or with Streamlabs or OBS as the source: they copy the stream as it is
encoded, so they cost no extra CPU or GPU.

- **Rec** records to a file and shows how long it has been running. If the encoder restarts
  mid-recording, it carries on in a new file marked *part 2* rather than stopping.
- **Replay** switches the replay buffer on, which keeps the last moments of the stream. **Save
  replay** then writes them to a file of their own.
- The folder button opens where they are saved - `Videos\Hydracast` unless you choose otherwise.

**Configuration -> Recording & hotkeys** sets the folder, the format (MKV, MP4, MOV or FLV; MKV
is the default because it is whole even after a crash), how many seconds the replay buffer holds,
and whether recording or the replay buffer start by themselves whenever you go live.

The same tab sets **hotkeys**, which work while Hydracast is behind a game: go live, record,
replay buffer, save a replay, Live / Studio mode, push to live, one per scene to switch to it,
and one per mixer channel to mute it. Click a hotkey and press the keys; a letter or number needs
Ctrl or Alt with it, function keys and the number pad work alone.

**Transitions.** The **Transition** picker beside the Live / Studio switch sets how one scene
gives way to the next on air: cut, fade, slide, zoom, or a **stinger** - a video (WebM keeps its
transparency) played over the change, with the scene underneath swapped at the *cut* point you set.

**Animations.** Every visual source has *Appears with* and *Leaves with* under **Animation** in its
properties - fade, slide, zoom or pop. They play when the source is shown or hidden, and when its
scene goes on air.

**Alert boxes** open in the **alert studio** (double-click one, or add one). On the left are the
events it announces - follow, subscription, gifted subs, cheer, raid, tip - each with a tick;
on the right a live preview, a **Test** button and its settings:

- **Message** - a template, one line of the alert per line, with `{name}`, `{amount}`,
  `{detail}`, `{message}`, `{destination}` (the name you gave the destination the event came
  from) and `{platform}` filled in from the event. They can be written `$name`, `$destination`
  and so on as well. Click a chip to insert one; a line with nothing to say is left out. The typed text, the name, the amount and the sender's
  message each have their own colour, and the filled-in words can wave, bounce, pulse or shake.
  Font, bold, italic, uppercase, outline and background are here too.
- **Timing and motion** - how long it waits before showing, how it arrives and how long that
  takes, its time on screen, how it leaves and how long that takes, and how long after the picture
  the words arrive and with which animation. A strip under the preview draws that timeline.
- **Picture and sound** - an image or video (WebM keeps its transparency) above or behind the
  text, a sound, its volume, and whether you hear it too.

*All events* holds the shared settings. Choose an event and change anything, and that change
applies to that event alone - it is marked as its own, and **Use the shared settings** drops it
again. So one box can give a raid a different message, colour, sound and timing from a follow.

**Packs.** The two arrows at the top of **Scenes** export and install packs: a `.hydrapack` file
holding chosen scenes, everything in them, the images, videos and sounds they use, and optionally
the scene transition. Installing adds the scenes beside your own, scaled to your canvas, and never
changes what is on air. A pack is treated as someone else's file: it can only use the files it
carries, cannot open pages from disk, and does not choose which window, camera or device you
capture - those arrive empty for you to point at your own.

**Your account.** The person icon in the sidebar signs this PC in to your Hydracast account: it
shows a code, you confirm it in your browser, and no password is typed into the app. Signed in,
your scenes are saved here first and then backed up to the account - retried by itself if it does
not get through - and a PC with no scenes of its own starts from that backup. **Library** lists
the packs you have bought or published; *Add to my scenes* brings one in. Purchased packs are kept
encrypted and tied to your account and this PC, work on up to three PCs, keep working offline for
a week at a time, and are left out of anything you export. The backup holds your scenes and their
settings, not the image and video files on your disk.

**Game detection.** When a game has been the window in front for a few seconds, Hydracast looks
its name up in Twitch's (or Kick's) category list and, if the channel is not already set to it,
pops up *"Playing X? Set it as the game on Twitch and Kick"*. **Set game** pushes the category to
every connected destination; **Not now** drops that game until Hydracast restarts. It only ever
asks - nothing is changed without the click - and it needs at least one connected Twitch or Kick
account. Switch it off under **Settings → Application → Suggest the game being played**.

Canvas size, frame rate, bitrate and encoder are under **Settings → Application → Video source**.
With the encoder on *Auto*, Hydracast tries NVENC, QuickSync and AMF against your actual GPU and
falls back to x264. Pressing **Go live** starts the studio's encoder and then the destinations; it
stops again when the last destination does.

What it does not do, and why:

- **Hook into the game.** OBS and Streamlabs inject a DLL into the game to read its frames; Hydracast
  captures the game's window from outside. That is why Game capture has no anti-cheat hook, hook
  rate, third-party overlay, premultiplied alpha or 10-bit colour space options - they configure a
  hook that is not there. The practical cost: a game in *exclusive* fullscreen may capture black, so
  run it borderless or use Display capture.
- **Capture one application's audio.** The mixer captures whole output devices. To separate the
  game from music or voice chat, route them to different devices - Windows' per-app output
  setting, or a virtual mixer such as Wave Link or VoiceMeeter - and tick the ones you want.
- **Separate audio tracks.** Everything on the mixer goes out as one stereo mix.
- **Hide the mouse cursor** in display and window captures.
- **Streamlabs' cloud widgets natively** (tip jar, goals, stream boss, spin wheel, media share).
  They are web pages served from a Streamlabs account - add them as a Browser source.
- **Browse the catalogue from inside the app.** Packs are found and bought on the website
  (`site/`); the app's **Account** window lists what you own and adds it to your scenes.
- **Animated GIFs.** An image is drawn as its first frame; use a WebM for anything that moves.
- **Instant replay, NDI, VLC playlists and OpenVR capture.**

An install that was already streaming through Streamlabs keeps doing so after an update: the
studio arrives switched off, and one button in the panel turns it on. **Use Streamlabs / OBS** in
the same panel switches back.

---

## Pointing Streamlabs at Hydracast

1. Start Hydracast. The top bar shows the ingest endpoint and key — both have copy buttons.
2. In Streamlabs: **Settings → Stream → Stream to custom ingest**.
3. Server: `rtmp://localhost:1935/live`  ·  Stream key: `streamlabs`
4. Hit **Go Live** in Streamlabs. Hydracast's preview lights up and the status pill flips to
   *Streamlabs connected*.
5. Hit **Go live** in Hydracast to push to every enabled destination.

The port, application path and local key are all editable under **Settings → Application**;
changing them restarts the ingest server in place.

Windows Firewall will ask for network access the first time — Hydracast has to bind a local
RTMP port, so allow it on private networks.

---

## Per-platform video bitrate

Every destination runs its own ffmpeg process, so each one can carry a different bitrate from
the same source feed. Each card has a mode chip that expands into an inline control:

| Mode | What happens | Cost |
| --- | --- | --- |
| **Passthrough** | `-c copy`, the Streamlabs feed is forwarded byte-for-byte | ~0% CPU |
| **Re-encode** | Video is transcoded to your target bitrate with CBR rate control | one encoder session per destination |

Re-encode mode also exposes encoder (x264 / NVENC / QuickSync / AMF — only the ones your ffmpeg
actually supports are offered), resolution, frame rate, buffer size, audio bitrate and keyframe
interval. Bitrate changes apply the next time that destination starts.

A typical setup: send 8000k out of Streamlabs, pass it through to Twitch untouched, and
re-encode a 4000k copy for Facebook — one capture, two very different outputs.

---

## Chat

Twitch, YouTube and Kick messages are merged into one feed, each tagged with its platform icon
and the timestamp the platform itself assigned to the message.

- **Twitch** — anonymous read-only IRC. Just enter the channel name; no token, no login.
- **YouTube** — no key, no login. Enter your `@handle`, channel id or channel URL and the feed
  finds whatever is live on it, waiting and checking every 30 seconds if you are not live yet (a
  video id pins it to one broadcast). It reads the unfiltered "Live chat" view the way
  youtube.com's own chat window does, including Super Chats, stickers and memberships. That feed
  is not documented, so it can change without notice; the connector reports which step broke.
  A YouTube Data API v3 key is the fallback: with one set, chat goes through Google's official API
  instead, and the viewer count is shown.
- **Kick** — read-only over Kick's public Pusher socket; enter the channel name, no login. The
  chatroom id is looked up automatically, but that lookup sits behind Cloudflare. If the feed
  reports a challenge, open `kick.com/api/v2/channels/<your-channel>` in a browser and paste the
  `chatroom.id` into the Chat & viewers tab. Kick does not document this endpoint, so it can change without
  notice — the connector reports exactly what broke rather than showing an empty feed.

Facebook, Trovo and TikTok are relay-only: their chat needs an OAuth app registration, which
Hydracast deliberately avoids.

Click a platform chip to mute that source in the feed, double-click it to reconnect.

---

## Connecting your account

**Twitch**, **Kick** and **YouTube** destinations can be connected with a login
instead of hand-copied credentials. Settings > Destinations > **Automated destination** >
**Connect**, and Hydracast fills in the rest:

- your channel name, so chat needs no typing
- your **stream key** - and for Kick the ingest URL too - read straight from the
  platform, with a Refresh button for when you reset it
- your viewer count, with no developer app of your own required
- your stream title and category, editable from inside Hydracast
- permission to send chat as you, from the composer under the chat feed
- follower alerts in the activity feed

Neither ever sees your password: approval happens on the platform's own site.
Twitch shows a code at `twitch.tv/activate`; Kick opens a consent page and
returns to a loopback listener that closes straight after. Tokens are encrypted
at rest with the operating system's own key store (DPAPI on Windows) and kept in
`hydracast.auth.json`, deliberately apart from the plain-text config.

Twitch logins do not lapse: our client type has no refresh-token deadline, so
only a password change or revoking Hydracast ends one. Kick's do eventually -
its tokens carry an expiry - and when any login stops working the app says so on
launch with a Reconnect button rather than letting you find out mid-broadcast.

Disconnect revokes the token with Twitch; Kick publishes no revocation endpoint,
so its tokens are dropped locally and left to expire.

Manual setup is still there under "Set up manually instead" for anyone who would
rather not connect an account.

### YouTube logs in through your own Google project

The permission that sends chat is *sensitive* to Google, which caps an
unverified project at 100 users for its lifetime, so Hydracast cannot ship one
client for every download. Each user brings their own instead, once:

1. In [console.cloud.google.com](https://console.cloud.google.com) create a
   project and enable the **YouTube Data API v3**.
2. Set up the **OAuth consent screen** as *External*, then **Publish app**. Left
   in *Testing*, Google ends every login after seven days.
3. Create an **OAuth client ID** of type **Desktop app**.
4. Paste its ID and secret into the YouTube destination and press **Connect**.
   Google warns that the app is unverified - it is your own, so continue.

A connected YouTube account fills in the stream key **YouTube Studio's live
dashboard is using** - the key chosen in its Key menu - so a key reset or a
second key no longer leaves Hydracast streaming somewhere nobody is watching;
press **Refresh stream key** after changing it. It also fills in the channel
for chat, sends chat from the composer (`/yt hello`), and gives the viewer count
without an API key. The client secret is sealed with the other secrets.
Disconnect revokes the login with Google.

### Kick needs one piece of infrastructure

Kick has no public OAuth client type: its token endpoint demands the client
secret for the code exchange *and* for every refresh. Hydracast ships unpacked,
so that secret cannot travel with it. It lives in a small Cloudflare Worker
instead - see [`broker/`](broker/) - which also receives Kick's follower
webhooks, since Kick delivers events only to a public HTTPS URL. The app runs
the whole PKCE flow itself and never sees the secret.

---

## Sending chat

The composer under the chat feed sends as your connected account.

- Type a message and it goes to **every** connected platform at once.
- Prefix it to pick one: `/twitch hello`, `/kick hello`, `/youtube hello` (`/yt`
  works too).
- The chips above the box show exactly where a message will land before you send.

Twitch chat commands (`/me`, `/ban`) are not processed by the send API, so an
unrecognised slash is sent as literal text and the composer says so rather than
pretending it ran a command.

---

## Titles and categories

Settings > Destinations > **Titles & categories** sets what every connected
destination is showing, without opening a dashboard per platform.

- One shared title, pushed to every connected destination, is optional - turn it
  off and each destination keeps its own.
- Any destination can override the shared title by typing its own; clear it to
  rejoin.
- Categories are **per destination** on purpose. Twitch and Kick both number
  their games, but with different numbers for the same game, so a shared
  category would quietly set the wrong one somewhere.

Kick reports the title and category only for a *live* stream, so while you are
offline they read back blank however they were set. Hydracast shows what it last
sent in that case and says so, rather than presenting an empty field as fact.

---

## Viewer counts

While a destination is live, its card shows the platform's own concurrent viewer count next to
the name, and the header sums every destination that is reporting one. The count disappears the
moment that destination stops - an idle relay has no audience to report, and polling one would
only spend API quota for nothing.

- **Twitch** — connect your account and it just works. Without a login, Twitch will not publish
  a count anonymously, so the fallback is to register your own application at
  `dev.twitch.tv/console/apps` and paste its client id and secret into the Chat & viewers tab.
  With neither, the card simply shows `--`.
- **YouTube** — read from the same Data API key as chat, sampled once a minute. A broadcaster who
  has hidden the count on the watch page hides it here too.
- **Kick** — read from the same undocumented channel endpoint that resolves the chatroom id, so
  it carries the same Cloudflare caveat.

Facebook, Trovo, TikTok and custom RTMP destinations put their live counts behind an
account-scoped OAuth token, so they show `--` rather than a guess. Hovering any `--` says why.
The total is a plain sum: someone watching on two platforms is counted twice, exactly as each
platform's own dashboard counts them.

The chat header carries the layout controls: **Aa** opens a slider for the message text size,
and the eye button hides the video preview so chat can take the whole width. Drag the divider
between the preview and the chat column to resize it.

---

## Layouts

The workspace is built from four panels — preview, destinations, chat and activity — each with its
own title bar and a chevron that rolls it up to a single line.

Press the **pen** in the title bar to edit the arrangement. Every panel then gains controls to move
it up or down its column, send it to the other column, or hide it. Drag the divider between the
columns to change their widths.

Editing never writes into a saved layout. Changes collect as a draft, shown as **Name (\*)** in the
title bar, and the menu offers **Save** (into the current layout), **Save current as...** (a new
one) or **Revert**. **Default** is never overwritten and cannot be renamed or deleted, so selecting
it always restores the original arrangement — the reliable way back from any experiment.

---

## When a destination will not connect

Every relay is checked before ffmpeg is launched, and **Test destination** in the settings editor
runs the same checks on demand — it validates the URL and key, resolves the host, opens a TCP
connection and completes the TLS handshake, reporting each step. Anything that fails lands in the
Activity log along with ffmpeg's own stderr and the exact command that was run, with the stream
key redacted.

A relay that never reaches `live` is treated as a configuration problem, not a blip: it retries
with a widening back-off and then stops, so the cause stays on screen instead of being buried
under an endless "reconnecting".

**Kick specifically.** Kick runs on Amazon IVS, which issues every channel its own ingest host,
so there is no shared URL that works for anyone else — paste the Stream URL from your Kick
dashboard exactly as shown. If it gives only the host, the `:443/app` part is filled in when the
relay starts; the value you typed is never rewritten, and the log states the address actually
published to. IVS is also stricter than Twitch: it terminates any session whose keyframe interval
exceeds 2 seconds or whose bitrate is over the channel ceiling, and it holds a session open for
up to a minute after a disconnect, rejecting reconnects with the same key in the meantime. In
passthrough mode the keyframe interval is whatever Streamlabs sends, so set Streamlabs to 2 s
or switch the destination to re-encode.

---

## Metrics

- **Latency** — real TCP round-trip to that platform's ingest edge, sampled every 5 seconds and
  drawn as a sparkline.
- **Outgoing** — bitrate ffmpeg is actually pushing, parsed from its progress stream.
- **Dropped** — frames dropped on that destination.
- **Health** — a 0–100 composite of encode speed, dropped frames, latency and reconnect count.

If a platform drops the connection, the relay reconnects on its own (configurable, on by
default) and the card shows *Reconnecting* rather than silently dying.

---

## Verifying the pipeline

```bash
npm run test:pipeline
```

This boots the real ingest server, publishes a synthetic 6000k feed into it, stands up a second
RTMP server as a stand-in platform, and asserts the relay delivers full rate in passthrough mode
and the requested lower rate in re-encode mode. Requires `ffmpeg` on `PATH`.

---

## Layout

```
src/
  main/          Electron main process
    ingest.ts      local RTMP server + HTTP-FLV preview source
    relay.ts       per-platform ffmpeg processes, stats, reconnect
    latency.ts     TCP round-trip probe
    config.ts      persisted settings (userData/hydracast.config.json)
    diagnose.ts    destination config + DNS/TCP/TLS checks
    viewers.ts     per-platform concurrent viewer counts while live
    auth/          device-code login, encrypted token store, stream-key fetch
    http.ts        requests issued through Chromium's network stack
    chat/          Twitch IRC, YouTube live chat and Kick Pusher connectors
  preload/       context-isolated IPC bridge
  renderer/      React UI
  shared/        types shared across the bridge
```

ffmpeg resolution order: the path set in Settings, then the bundled `ffmpeg-static` binary, then
`ffmpeg` on `PATH`.

---

## Licence

Proprietary - Copyright (c) 2026 Khalid Tawabini. All rights reserved. See [LICENSE](LICENSE).
Versions published earlier under the MIT License stay under it.
