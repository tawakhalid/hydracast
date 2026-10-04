/**
 * The agreements people make with Hydracast, and the guide to how accounts
 * and platform connections work.
 *
 * Each document carries a version. Accepting one records that version and a
 * SHA-256 of the exact text shown, so a record always says which words were
 * agreed to. Changing a document's words means giving it a new version, and
 * everyone is asked to accept it again the next time they sign in.
 *
 * This text was drafted to fit how the site and app actually behave. Have it
 * reviewed by a lawyer licensed in Saudi Arabia before relying on it.
 */
import type { Safe } from './html'
import { html } from './html'

export const OPERATOR = {
  name: 'Khalid Tawabini',
  site: 'hydracast.space',
  email: 'tawakhalid@gmail.com',
  law: 'the Kingdom of Saudi Arabia'
}

/** Minimum ages, and the platform's share of a sale. */
export const MIN_AGE = 13
export const SELLER_AGE = 18
export const FEE_PERCENT = 10
export const HOLD_DAYS = 30
export const MIN_PAYOUT_CENTS = 1000

export type DocId = 'terms' | 'guidelines' | 'privacy' | 'creator'

export interface LegalDoc {
  id: DocId
  title: string
  version: string
  path: string
  /** One line for the index and for the acceptance page. */
  summary: string
  body: Safe
}

const mail = html`<a href="mailto:${OPERATOR.email}"><u>${OPERATOR.email}</u></a>`
const link = (href: string, text: string): Safe => html`<a href="${href}"><u>${text}</u></a>`

/* ----------------------------------------------------------------- terms ---*/

const terms: LegalDoc = {
  id: 'terms',
  title: 'Terms of Service',
  version: '2026-10-04',
  path: '/terms',
  summary: 'The agreement between you and Hydracast for using the app, the site and the pack library.',
  body: html`
    <h2>1. Who we are and what this covers</h2>
    <p>
      Hydracast is a desktop streaming studio for Windows (the <b>app</b>) and the website at ${OPERATOR.site}
      with its library of packs (the <b>site</b>). Both are run by ${OPERATOR.name}, an individual
      (<b>we</b>, <b>us</b>). These Terms are an agreement between you and us. They apply whenever you use the
      app or the site, with or without an account.
    </p>
    <p>
      The ${link('/guidelines', 'Community Guidelines')} and the ${link('/privacy', 'Privacy Policy')} are part of
      these Terms. If you publish or sell packs, the ${link('/creator-terms', 'Creator and Seller Terms')} apply too.
    </p>

    <h2>2. Agreeing to these Terms</h2>
    <p>
      You agree to these Terms by ticking the box and pressing <b>I agree</b> when you create an account, when
      you first sign in, or when we ask you to accept a new version. That act is your electronic signature. We keep
      a record of it - which version you accepted, a fingerprint (SHA-256) of the exact text, the time, and the
      internet address and browser it came from - signed with our key so it cannot be altered. You can see your
      records on your ${link('/account', 'account page')}. Electronic records and signatures have legal effect
      under the laws of ${OPERATOR.law}, including its Electronic Transactions Law.
    </p>
    <p>If you do not agree, do not create an account and do not use the site or the app.</p>

    <h2>3. Who can use Hydracast</h2>
    <ul>
      <li>You must be at least <b>${MIN_AGE}</b>, and old enough where you live to agree to these Terms, or have a parent or guardian agree for you.</li>
      <li>To sell packs or receive payouts you must be at least <b>${SELLER_AGE}</b>.</li>
      <li>You may not use Hydracast if we have closed your account before, or if the law forbids you from using it.</li>
    </ul>

    <h2>4. Your account</h2>
    <ul>
      <li>One account is for one person. Give a name that is not misleading and does not impersonate anyone.</li>
      <li>Keep your password and your sign-in methods to yourself. You are responsible for what happens under your account.</li>
      <li>Tell us straight away at ${mail} if you think someone else is using it. You can sign any PC out of your account from the account page.</li>
      <li>How signing in and connecting Twitch or Kick works is explained in ${link('/help/accounts', 'How accounts and connections work')}.</li>
    </ul>

    <h2>5. The app and other platforms</h2>
    <p>
      The app sends your stream to platforms such as Twitch, Kick and YouTube, and can read chat and events from
      them. We are not affiliated with, endorsed by or responsible for those platforms. When you stream to them or
      connect an account, their own terms and rules apply to you as well, and you must follow them. What you
      broadcast is your responsibility.
    </p>
    <p>
      The app is free. It may update itself or ask you to update, and features may change. Keep your own copies of
      anything important - scene backups to your account are a convenience, not a guarantee.
    </p>

    <h2>6. Content and conduct</h2>
    <p>
      Everything you upload, publish, name or describe on Hydracast must follow the
      ${link('/guidelines', 'Community Guidelines')}. In particular, <b>sexual or sexually suggestive content and nudity
      are not allowed anywhere on Hydracast</b>. You must not:
    </p>
    <ul>
      <li>break the law, or help anyone else do so;</li>
      <li>upload anything you do not have the right to share;</li>
      <li>upload anything harmful - malware, trackers, or packs that try to reach anything beyond what they show;</li>
      <li>try to get into accounts, data or systems that are not yours, test our security without permission, or overload the service;</li>
      <li>copy, scrape or resell the library, or get around payments or licences;</li>
      <li>harass, threaten, deceive or impersonate anyone.</li>
    </ul>
    <p>
      Every pack is looked at by a person before it is listed, but we do not promise to catch everything. Anyone can
      report a pack with the <b>Report</b> link on its page, or by writing to ${mail}.
    </p>

    <h2>7. Packs: what you may do with them</h2>
    <p>
      Packs are made by members of the community, not by us. When you get a pack - free or bought - its creator
      gives you a personal licence to use it in your own streams, videos and channel pages, including ones that earn
      money. You may change it for your own use. You may not sell, share, re-upload or give away the pack or its
      files, or claim it as your own work. A pack bought on the site is tied to your account and works on up to
      3 of your PCs.
    </p>

    <h2>8. Buying packs</h2>
    <ul>
      <li>Prices are shown before you pay. Payment is taken by PayPal; we never see your card or bank details.</li>
      <li>You buy from us, on the creator's behalf. A purchase is complete only once PayPal confirms the full price.</li>
      <li>A bought pack is added to your library and used through the app. It is not handed out as a file.</li>
      <li>
        <b>Refunds:</b> if a pack does not work or is not as described, ask for a refund within 14 days of buying it
        by writing to ${mail}. We may also refund where the law requires or where a pack is removed for breaking the
        Guidelines. A refunded pack leaves your library.
      </li>
      <li>If you open a payment dispute or chargeback instead of asking us, we may suspend purchases on your account while it is resolved.</li>
    </ul>

    <h2>9. Fees for creators</h2>
    <p>
      For every paid sale, <b>Hydracast keeps ${FEE_PERCENT}% of the price as its platform fee</b>, and PayPal's own
      processing fee for the payment is also taken from the price. The creator receives what is left. The full
      details, with an example, are in the ${link('/creator-terms', 'Creator and Seller Terms')}. Publishing free packs
      costs nothing.
    </p>

    <h2>10. Ending your use</h2>
    <p>
      You can stop using Hydracast at any time. To close your account, write to ${mail}. We may suspend or close an
      account, remove packs, or withhold payouts, if you break these Terms or the Guidelines, if we are required to
      by law, or to protect other people or the service. Where it is safe to do so we will tell you why.
    </p>

    <h2>11. Disclaimers</h2>
    <p>
      Hydracast is provided as it is and as available. We work to keep it secure and running, but we do not promise
      that it will be uninterrupted, error-free, or right for any particular purpose, or that a stream will reach a
      platform. To the extent the law allows, we make no other promises about the app, the site or the packs.
    </p>

    <h2>12. Limits on liability</h2>
    <p>
      To the extent the law allows, we are not liable for indirect or consequential losses, lost earnings, lost
      audience, or lost data, and our total liability to you for any claim is limited to the larger of the amount you
      paid us in the twelve months before the claim, or 100 Saudi riyals. Nothing in these Terms limits liability
      that the law does not allow to be limited, such as for fraud or deliberate wrongdoing.
    </p>

    <h2>13. Your responsibility to us</h2>
    <p>
      If someone makes a claim against us because of content you uploaded or the way you used Hydracast in breach of
      these Terms, you agree to cover our reasonable costs of dealing with it, to the extent the law allows.
    </p>

    <h2>14. Changes</h2>
    <p>
      We may update these Terms. If a change matters, we will show you the new version and ask you to accept it the
      next time you sign in, and changes to fees will be announced at least 30 days before they apply. If you do not
      accept, you may stop using your account and ask us to close it.
    </p>

    <h2>15. Law and disputes</h2>
    <p>
      These Terms are governed by the laws of ${OPERATOR.law}. Please write to us first so we can try to settle any
      problem. If we cannot, disputes go to the competent courts of ${OPERATOR.law}, unless the law where you live
      gives you a right to bring them elsewhere. If any part of these Terms cannot be enforced, the rest still
      applies. These Terms are written in English; if they are translated, the English version is the one that counts.
    </p>

    <h2>16. Contact</h2>
    <p>${OPERATOR.name} - ${mail}</p>
  `
}

/* ------------------------------------------------------------ guidelines ---*/

const guidelines: LegalDoc = {
  id: 'guidelines',
  title: 'Community Guidelines',
  version: '2026-10-04',
  path: '/guidelines',
  summary: 'What may and may not be published on Hydracast, and what happens when something breaks the rules.',
  body: html`
    <p>
      Hydracast is made by the community for the community - streamers of every age use it, including teenagers.
      Everything published here must be fit for a general audience. These rules apply to packs and everything
      inside them, previews and videos, names, descriptions, tags, profile names and pictures, and reports.
    </p>

    <h2>Not allowed - ever</h2>
    <ul>
      <li><b>Sexual content.</b> No nudity, partial nudity, sexual acts, sexually suggestive poses or imagery, fetish content, or sexual language. Not in a pack, a preview, a name or a description - no exceptions for "artistic" or "censored" versions.</li>
      <li><b>Anything sexualising or endangering children.</b> Zero tolerance. The account is closed and the material is reported to the authorities.</li>
      <li><b>Hate and harassment.</b> Nothing attacking or demeaning people for who they are, and nothing targeting a real person.</li>
      <li><b>Violence and gore.</b> No graphic violence, gore, or content praising violence, terrorism or self-harm.</li>
      <li><b>Illegal content.</b> Nothing unlawful under the laws of ${OPERATOR.law} or where you live, and nothing promoting illegal drugs, weapons, gambling or scams.</li>
      <li><b>Other people's work.</b> No ripped or copied overlays, artwork, fonts, music or sounds you do not have the rights to share. No platform or brand logos used without permission.</li>
      <li><b>Harmful packs.</b> No malware, no trackers, no browser sources that collect data, mine, redirect, or open anything other than what the pack shows. A pack must do what its page says.</li>
      <li><b>Private information.</b> Nobody's personal details, addresses, messages or photos without their consent.</li>
      <li><b>Deception.</b> No misleading previews, fake downloads, spam, or impersonating Hydracast, a platform or another creator.</li>
    </ul>

    <h2>How the rules are enforced</h2>
    <ul>
      <li>A person looks at every pack before it is listed. A pack that breaks these rules is rejected, with a reason.</li>
      <li>Anyone can report a pack from its page. Reports are reviewed as soon as we can, and serious ones first.</li>
      <li>Breaking the rules can mean the pack is removed, the account is suspended or closed, payouts for the pack are withheld and buyers refunded, and - for illegal content - a report to the authorities.</li>
      <li>If you think we got a decision wrong, write to ${mail}.</li>
    </ul>

    <h2>Copyright complaints</h2>
    <p>
      If a pack uses your work without permission, write to ${mail} with: who you are, what the work is, the link to
      the pack, and a statement that you own the work or act for its owner. We will look into it and remove the pack
      if the complaint is made out.
    </p>
  `
}

/* --------------------------------------------------------------- creator ---*/

const creator: LegalDoc = {
  id: 'creator',
  title: 'Creator and Seller Terms',
  version: '2026-10-04',
  path: '/creator-terms',
  summary: `For publishing packs: your rights, the ${FEE_PERCENT}% platform fee on sales, and how payouts work.`,
  body: html`
    <p>
      These terms apply when you publish a pack on Hydracast, free or paid. They add to the
      ${link('/terms', 'Terms of Service')} and the ${link('/guidelines', 'Community Guidelines')}.
    </p>

    <h2>1. Who can publish and sell</h2>
    <ul>
      <li>To publish free packs you must be at least ${SELLER_AGE}, or have a parent or guardian's permission.</li>
      <li>To sell packs and receive payouts you must be at least <b>${SELLER_AGE}</b> and own the PayPal account you give us.</li>
    </ul>

    <h2>2. Your work stays yours</h2>
    <p>
      You keep ownership of what you publish. You confirm that it is your own work, or that you have every right
      needed to share and sell it - including fonts, sounds, music and images inside it - and that it follows the
      Community Guidelines. You give us a worldwide, non-exclusive, royalty-free licence to store, copy, show, make
      previews of, promote and deliver your pack to the people who get it, for as long as it is on Hydracast and,
      for packs that were bought, for as long as the buyers keep them. You give each person who gets your pack the
      personal licence described in section 7 of the Terms of Service.
    </p>

    <h2>3. Review and removal</h2>
    <p>
      Every pack is reviewed before it is listed and may be rejected. You can delete a free pack at any time. A paid
      pack that has been bought is taken off sale instead of deleted, so that buyers keep what they paid for.
    </p>

    <h2>4. Prices and the platform fee</h2>
    <p>
      You choose the price (from 1.00 to 500.00 USD) or make the pack free. Buyers pay the price you set, and nothing
      is added on top. For every paid sale:
    </p>
    <ol>
      <li>The buyer pays the full price to Hydracast through PayPal.</li>
      <li><b>Hydracast keeps ${FEE_PERCENT}% of the price</b> as its platform fee. It pays for hosting, storage, delivery, licensing and reviewing packs.</li>
      <li><b>PayPal's processing fee</b> for that payment - set by PayPal and shown to us when the payment is taken - is also taken from the price.</li>
      <li>If we are ever required by law to collect tax on a sale, it is taken from the price as well and shown on the sale.</li>
      <li><b>You receive everything that is left.</b></li>
    </ol>
    <p>
      <b>Example:</b> a pack sells for 10.00 USD. Hydracast keeps 1.00 (${FEE_PERCENT}%). If PayPal's fee for that
      payment is 0.84, you receive 10.00 - 1.00 - 0.84 = <b>8.16 USD</b>. The exact split of every sale is shown on
      your ${link('/orders', 'Orders')} page.
    </p>
    <p>We will tell you at least 30 days before the platform fee changes. A change never applies to sales made before it.</p>

    <h2>5. Payouts</h2>
    <ul>
      <li>Your earnings are paid to the PayPal address on your account page, through PayPal Payouts. We pay PayPal's fee for sending them.</li>
      <li>A sale can be paid out once it is <b>${HOLD_DAYS} days old</b>. The wait leaves time for refunds and payment disputes.</li>
      <li>Payouts are sent when what you are owed reaches at least <b>${(MIN_PAYOUT_CENTS / 100).toFixed(2)} USD</b>, and at least once a month.</li>
      <li>If a sale is refunded or reversed after you were paid for it, your share of it is taken from your next payouts.</li>
      <li>Check your PayPal address. A payout sent to the address you gave counts as paid.</li>
      <li>You are responsible for any tax on what you earn, in the place where you live.</li>
    </ul>

    <h2>6. When we may hold payouts</h2>
    <p>
      We may hold a payout while we look into a report, a dispute, a suspected breach of these terms, or a request
      from PayPal or the authorities. If a pack is removed for breaking the rules, its buyers may be refunded and the
      earnings from it are not paid.
    </p>

    <h2>7. Contact</h2>
    <p>Questions about sales or payouts: ${mail}</p>
  `
}

/* --------------------------------------------------------------- privacy ---*/

const privacy: LegalDoc = {
  id: 'privacy',
  title: 'Privacy Policy',
  version: '2026-10-04',
  path: '/privacy',
  summary: 'What Hydracast keeps about you, why, where, for how long, and how it is protected.',
  body: html`
    <p>
      ${OPERATOR.name} runs Hydracast and is responsible for the personal data described here. We follow the laws
      of ${OPERATOR.law}, including its Personal Data Protection Law. We keep as little as we can, we do not sell
      it, and there is no advertising or tracking on the site or in the app.
    </p>

    <h2>What the site keeps</h2>
    <ul>
      <li><b>Your account:</b> the name you show, your picture if a sign-in provider gives one, and your email address with a salted, slow hash of your password if you sign up with email. We never see your password itself.</li>
      <li><b>Sign-in providers:</b> if you sign in with Twitch, Google or Kick, only which provider and the id it gives your account. We ask only for your public profile, use it once, and keep no access to your account there.</li>
      <li><b>Sessions:</b> a sign-in cookie (<code>hc_session</code>) so you stay signed in. Only a hash of it is stored on our side. A second, short-lived cookie is used during a provider sign-in. There are no other cookies.</li>
      <li><b>PCs you sign in:</b> each copy of the app gets its own token (stored only as a hash), the name of the PC, and when it was last seen.</li>
      <li><b>Agreements:</b> when you accept a document - which one, its version and fingerprint, the time, your internet address and browser - as proof of your agreement.</li>
      <li><b>Scene backups:</b> if you turn backups on, your scene collection from the app, with earlier versions. It includes the names and settings of your sources, which can include file locations on your PC and the web addresses of browser sources. Stream keys are not part of it.</li>
      <li><b>Packs you publish</b>, their previews, and reports and review decisions about them.</li>
      <li><b>Purchases and payouts:</b> what was bought, prices and fees, PayPal's order and payment ids, and the PayPal email address you give for payouts. Card and bank details stay with PayPal.</li>
      <li><b>Security records:</b> counts of failed sign-ins, kept short-term to stop password guessing.</li>
    </ul>

    <h2>What stays on your PC</h2>
    <p>
      The app keeps its settings on your PC. Stream keys, platform logins (Twitch and Kick access tokens), your
      Hydracast sign-in and bought packs are stored encrypted with Windows' own data protection, so they can only
      be read by your Windows account on that PC. They are not sent to the site. Chat and events from your channels
      are read by the app on your PC and are not sent to us. When you connect Kick, the sign-in passes through our
      small sign-in helper, which adds Hydracast's Kick app secret to the exchange and keeps nothing.
    </p>

    <h2>Why we use it</h2>
    <ul>
      <li>To run your account, deliver packs and backups, and keep you signed in - because you asked us to (our agreement with you).</li>
      <li>To take payments and pay creators - our agreement with you, and the law on financial records.</li>
      <li>To keep Hydracast safe, enforce the rules, and prove agreements - our legitimate interest, and legal obligations.</li>
    </ul>

    <h2>Who else handles it</h2>
    <ul>
      <li><b>Cloudflare</b> hosts the site, its database and its file storage. Data is encrypted while stored and while moving.</li>
      <li><b>PayPal</b> takes payments and sends payouts.</li>
      <li><b>Twitch, Google and Kick</b>, only if you choose to sign in with them.</li>
    </ul>
    <p>
      These providers may process data outside ${OPERATOR.law}, with the protections the law requires. We share
      data with authorities only when the law requires it, or to report illegal content.
    </p>

    <h2>How long we keep it</h2>
    <ul>
      <li>Account data, for as long as your account exists. We delete it within 30 days of you asking us to close the account.</li>
      <li>Purchase, payout and agreement records, for as long as the law requires us to keep financial and legal records, even after an account is closed.</li>
      <li>Signed-out sessions and failed sign-in counts, for a short time only.</li>
    </ul>

    <h2>How it is protected</h2>
    <ul>
      <li>The site only works over HTTPS, and tells browsers to never use anything else.</li>
      <li>Passwords are hashed with PBKDF2-SHA256 and a unique salt. Session and app tokens are stored only as SHA-256 hashes.</li>
      <li>The site runs no scripts at all, and forms only accept requests from the site itself.</li>
      <li>Sign-in attempts are rate-limited. Provider sign-ins use PKCE and a one-time state check.</li>
      <li>Pack licences and agreement records are signed with an Ed25519 key, so they cannot be forged or altered.</li>
      <li>In the app, secrets are encrypted with Windows data protection, packs you bought are encrypted on disk, and web pages in browser sources run in a sandbox with no access to your PC.</li>
    </ul>

    <h2>Your rights</h2>
    <p>
      You can ask to see the data we hold about you, to correct it, to have it deleted, or to withdraw a consent.
      Write to ${mail}. We answer within 30 days. You can also sign PCs out and stop backups yourself from your
      account page and the app.
    </p>

    <h2>Children</h2>
    <p>Hydracast is not for children under ${MIN_AGE}. If you believe a child under ${MIN_AGE} has an account, tell us and we will delete it.</p>

    <h2>Changes</h2>
    <p>If this policy changes in a way that matters, we will ask you to accept the new version when you next sign in.</p>
  `
}

export const DOCS: Record<DocId, LegalDoc> = { terms, guidelines, privacy, creator }
/** What everyone accepts to use an account. Creators accept `creator` too. */
export const REQUIRED: DocId[] = ['terms', 'guidelines', 'privacy']

/* ------------------------------------------------------------------ help ---*/

export const HELP_ACCOUNTS = html`
  <p class="sub">
    Plain answers to what happens when you make an account, sign the app in, and connect Twitch or Kick - what
    each step can see and do, and where everything is kept.
  </p>

  <h2>1. Your Hydracast account</h2>
  <p>
    You make one account on ${OPERATOR.site}, with an email and password or by continuing with Twitch, Google or
    Kick. When you continue with a provider, it asks you to share only your public profile - your id, name and
    picture. We use that once to know who you are, and keep no way to act on your account there. You can attach
    several providers to one account from your account page, so you always have a way back in.
  </p>
  <p>
    The first time you sign in, you read and accept the Terms of Service, the Community Guidelines and the Privacy
    Policy. Your acceptance is recorded and signed, and you can see the record on your account page.
  </p>

  <h2>2. Signing the app in to your account</h2>
  <ol>
    <li>In the app, open <b>Account</b> and press <b>Sign in</b>. The app shows a short code and opens this site.</li>
    <li>Sign in on the site if you are not already, check that the code matches, and press <b>Yes, sign it in</b>.</li>
    <li>The app receives its own token for your account. It never sees your password.</li>
  </ol>
  <p>
    That token is stored encrypted with Windows data protection on that PC. Packs you bought work on up to 3 PCs.
    To sign a PC out - for example one you no longer use - press <b>Sign out</b> beside it on your account page; it
    stops working at once.
  </p>

  <h2>3. Connecting Twitch in the app</h2>
  <p>
    Connecting Twitch lets the app show follows, subs, cheers and raids, send chat as you, fill in your stream key,
    and change your title and category. It uses Twitch's own sign-in for devices:
  </p>
  <ol>
    <li>In the app, press <b>Connect</b> on your Twitch destination. The app shows a code and opens twitch.tv/activate.</li>
    <li>Sign in on Twitch's own page, check the code, and approve. You never type your Twitch password into Hydracast.</li>
    <li>Twitch gives the app a token for exactly what you approved, which the app stores encrypted on your PC.</li>
  </ol>
  <p>
    Twitch shows you the permissions it is asking for: reading your stream key, sending chat, reading followers,
    subscriptions and cheers, and changing your stream title and category. You can disconnect in the app, or remove
    Hydracast at any time under <b>Connections</b> in your Twitch settings.
  </p>

  <h2>4. Connecting Kick in the app</h2>
  <ol>
    <li>In the app, press <b>Connect</b> on your Kick destination. Kick's own sign-in page opens in your browser.</li>
    <li>Sign in there and approve. You never type your Kick password into Hydracast.</li>
    <li>Kick's sign-in needs Hydracast's app secret, which cannot be put inside a desktop app safely, so the last step passes through our small sign-in helper. It adds the secret and hands the token straight back to the app, and keeps nothing. The exchange is protected with PKCE, so a stolen code is useless.</li>
  </ol>
  <p>
    The app can then read your channel and stream key, change your title and category, send chat, and receive follows
    and subs. The token is stored encrypted on your PC. You can disconnect in the app, or remove Hydracast from your
    Kick account's connected apps.
  </p>

  <h2>5. YouTube and other platforms</h2>
  <p>
    For YouTube, Facebook, TikTok, Trovo and custom servers you paste a stream key from the platform's dashboard.
    Stream keys are stored encrypted on your PC and sent only to that platform's own ingest server, over the
    connection the platform asks for.
  </p>

  <h2>6. If something looks wrong</h2>
  <ul>
    <li>Sign the PC out on your account page, disconnect the platform in its own settings, and change your password.</li>
    <li>Reset your stream key on the platform if you think it was seen by someone else.</li>
    <li>Tell us at ${mail}.</li>
  </ul>
`
