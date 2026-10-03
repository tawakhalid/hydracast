# Hydracast packs - the website

Where streamers find scene packs for Hydracast and creators publish them. One Cloudflare Worker
serves the pages, keeps accounts and the catalogue in D1, and the pack files in R2.

- **Anyone** can browse, search and download approved free packs.
- **Anyone signed in** can publish, and - once they have given a PayPal address - sell.
- **Nothing is listed until a reviewer approves it.** Until then only its owner and reviewers can
  see or download it.
- **A paid pack is bought once per account** and is never handed out as a file. It reaches its
  owners through the desktop app, with a signed licence naming the account and the PC.
- The landing page at `/` offers the download and account setup; the catalogue is at `/packs`.

## Money

A buyer pays the site through PayPal. From the price come PayPal's own fee, the site's commission
(`COMMISSION_PERCENT`, 10) and any tax held back (`TAX_PERCENT`, 0); the rest is the seller's. A
9.99 sale with a 0.59 fee is 1.00 commission and 8.40 to the seller. Sellers are not paid
automatically: the **Review** page lists what each is owed and a **Pay** button sends it to their
PayPal address from the site's PayPal balance. Paying by hand is deliberate - it leaves time to
refund a sale before its share has gone.

Refunds are made in PayPal itself; afterwards set that row of `purchases` to `refunded` so the
pack leaves the buyer's library at the next licence renewal. There is no refund button yet.

## The desktop app

`/api/app/*` is what Hydracast talks to, with a token of its own rather than the site's cookie:

- **Signing in** - the app shows a code, its owner confirms it at `/link`, the app is given a token.
  An account can be signed in on three PCs; the Account page lists them and signs them out.
- **Library and delivery** - the packs an account owns, and their files, each with a licence good
  for seven days. The app renews licences whenever it is online, which is what lets purchased
  content work offline for a week and stop working if a purchase is refunded.
- **Backup** - the account's scenes, saved by the app whenever they change.

## How it is put together

| | |
| --- | --- |
| `src/index.ts` | Routes, pages, upload checks, review |
| `src/auth.ts` | Sessions, passwords, and Twitch / Google / Kick sign-in |
| `src/shop.ts` | How a sale is split, and the three calls made to PayPal |
| `src/app.ts` | The desktop app's API: linking, licences, delivery, backup |
| `src/html.ts` | The page shell, escaping and the stylesheet |
| `migrations/` | The D1 schema |
| `test/site.test.mjs` | The whole site, end to end, in Miniflare |

An uploaded pack is checked with `src/shared/pack.ts` from the app itself, so what the site lists is
what Hydracast will install. On top of that the site refuses a pack carrying any file Hydracast
would not use, records which web hosts its browser sources open (shown to the reviewer and on the
pack's page), and checks the preview image by its bytes rather than its name.

The pages contain no JavaScript. Every action is a link or a form, and the content policy forbids
scripts outright - a pack's name and description are other people's text.

## Running it locally

```
npm install
npm run db:local      # creates the local database
npm run dev           # http://127.0.0.1:8787
npm test              # both suites, no network needed
```

Locally only email-and-password sign-in works unless you put provider credentials in `.dev.vars`
(same names as the secrets below).

## Putting it online

1. **Database and storage** - once:
   ```
   npx wrangler d1 create hydracast-site
   npx wrangler r2 bucket create hydracast-packs
   ```
   Paste the database id the first command prints into `wrangler.toml`, then `npm run db:remote`.

2. **Sign-in providers** - each is optional; one with no credentials is simply not offered. Register
   an app with each, giving it the redirect address shown, then store its id and secret:

   | Provider | Where | Redirect address |
   | --- | --- | --- |
   | Twitch | dev.twitch.tv/console/apps | `https://YOUR-SITE/auth/twitch/callback` |
   | Google | console.cloud.google.com - Credentials - OAuth client, type "Web" | `https://YOUR-SITE/auth/google/callback` |
   | Kick | kick.com/settings/developer | `https://YOUR-SITE/auth/kick/callback` |

   ```
   npx wrangler secret put TWITCH_CLIENT_ID
   npx wrangler secret put TWITCH_CLIENT_SECRET
   npx wrangler secret put GOOGLE_CLIENT_ID
   npx wrangler secret put GOOGLE_CLIENT_SECRET
   npx wrangler secret put KICK_CLIENT_ID
   npx wrangler secret put KICK_CLIENT_SECRET
   ```
   Use separate apps from the ones the desktop app and the broker use: their redirect addresses
   differ, and a problem with one should not take the other down.

3. **Licence key** - the site signs licences with a private key whose public half is built into
   the app (`src/shared/site.ts`). The pair generated during development is in `.dev.vars`, which
   is not committed; store its value with `npx wrangler secret put LICENSE_PRIVATE_KEY`. To make a
   new pair instead, replace both halves together - an app built with one will not accept
   licences signed by another.

4. **Selling** - optional; without it every pack is free. In the PayPal developer dashboard create
   a REST app on a **business** account, with **Payouts** enabled, then:
   ```
   npx wrangler secret put PAYPAL_CLIENT_ID
   npx wrangler secret put PAYPAL_CLIENT_SECRET
   ```
   Leave `PAYPAL_ENV = "sandbox"` in `wrangler.toml` until a sandbox purchase and payout have
   worked end to end, then set it to `"live"`.

5. **Email** - for "Forgot your password?". In the Cloudflare dashboard open Compute - Email
   Service - Email Sending and onboard the site's domain; it adds the SPF, DKIM and DMARC records
   itself. `wrangler.toml` already binds it as `EMAIL`. Sending to any address needs the Workers
   Paid plan. Mail comes from `no-reply@` the site's domain unless the `MAIL_FROM` var is set.
   Until the domain is onboarded, sending fails and the error is logged; nobody is told whether an
   address has an account either way.

6. **The installer** - upload it so `/download` has something to give:
   `npx wrangler r2 object put hydracast-packs/releases/Hydracast-Setup.exe --file <installer>`,
   or set `DOWNLOAD_URL` to wherever it is hosted. The portable build goes to
   `releases/Hydracast-Portable.exe` and is served at `/download/portable` (always from the bucket).

7. **The app** - set `DEFAULT_SITE_URL` in `src/shared/site.ts` to the site's address before
   building a release.

7. `npm run deploy`.

8. **Make yourself a reviewer.** Sign in on the live site, copy your user id from the Account page
   into `ADMIN_USER_IDS` in `wrangler.toml`, and deploy again. A **Review** link appears in the
   header. Reviewers are named by id rather than by email because a password account's email is
   not verified.

## Limits worth knowing

- **Pack size is capped at 25 MB** (`MAX_PACK_MB`). The Worker reads a pack whole to check it, so
  the ceiling is its memory, not storage. Raising it properly means uploading straight to R2 and
  checking the pack in pieces.
- **No email is sent.** So there is no address verification and no password reset; the sign-up form
  tells people to attach a Twitch, Google or Kick sign-in as their way back in. Adding a mail
  service fixes both.
- **PayPal has only been exercised against a stand-in.** The calls follow PayPal's documented
  API, but no sandbox or live payment has been made. Expect to adjust on the first real run.
- **Tax is a percentage you set, nothing more.** What you owe, and whether you must collect VAT or
  sales tax from buyers, depends on where you and they are; that needs an accountant, not code.
- **No report button, no account deletion page, no terms, refund or privacy pages yet.** Reviewers can
  delete any pack; an account can be removed with one `DELETE FROM users` (its packs and sessions
  go with it, but their R2 files need deleting too).
- **Accounts are never merged by email.** Signing in with Google and separately with a password
  makes two accounts; attach the second from the Account page of the first instead.
- `GET /api/packs` lists approved packs as JSON, for browsing from inside Hydracast later.
