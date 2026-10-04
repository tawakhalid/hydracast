#!/usr/bin/env node
/**
 * Sets a new password on a site account, for the site's operator.
 *
 *   node scripts/set-password.mjs you@example.com
 *
 * The password is typed here, hidden, and never leaves this PC: it is hashed
 * the way the site hashes passwords (PBKDF2-SHA256, 100,000 rounds, a fresh
 * 16-byte salt) and only the hash is written to the live database, through
 * wrangler and the operator's own Cloudflare login. It also clears any
 * sign-in lockout on the address, and signs the account out everywhere on
 * the site, so the old password and old sessions stop working together.
 *
 * Run it from the site folder, in an ordinary terminal - it needs to read
 * the keyboard, which Claude Code's ! commands cannot do.
 */
import { pbkdf2Sync, randomBytes } from 'crypto'
import { spawnSync } from 'child_process'

const ROUNDS = 100_000
const email = (process.argv[2] ?? '').trim().toLowerCase()
if (!/^[^\s@']{1,64}@[^\s@']{1,190}\.[^\s@']{2,}$/.test(email)) {
  console.error('Usage: node scripts/set-password.mjs you@example.com')
  process.exit(1)
}
if (!process.stdin.isTTY) {
  console.error('Run this in a terminal of your own, so the password can be typed without being shown.')
  process.exit(1)
}

/** Reads a line without showing it, a star per character. */
function hidden(prompt) {
  return new Promise((resolve) => {
    process.stdout.write(prompt)
    const stdin = process.stdin
    stdin.setRawMode(true)
    stdin.resume()
    stdin.setEncoding('utf8')
    let value = ''
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          stdin.setRawMode(false)
          stdin.pause()
          stdin.off('data', onData)
          process.stdout.write('\n')
          return resolve(value)
        }
        if (ch === '\u0003') {
          process.stdout.write('\n')
          process.exit(130)
        }
        if (ch === '\u007f' || ch === '\b') {
          if (value) {
            value = value.slice(0, -1)
            process.stdout.write('\b \b')
          }
          continue
        }
        value += ch
        process.stdout.write('*')
      }
    }
    stdin.on('data', onData)
  })
}

const password = await hidden(`New password for ${email}: `)
if (password.length < 10 || password.length > 200) {
  console.error('It has to be at least 10 characters.')
  process.exit(1)
}
if ((await hidden('Type it again: ')) !== password) {
  console.error('The two did not match. Nothing was changed.')
  process.exit(1)
}

const salt = randomBytes(16)
const hash = pbkdf2Sync(password, salt, ROUNDS, 32, 'sha256')
const stored = `pbkdf2$${ROUNDS}$${salt.toString('base64url')}$${hash.toString('base64url')}`

// One line and no double quotes: npx on Windows goes through cmd.exe.
const sql = [
  `UPDATE users SET password = '${stored}' WHERE email = '${email}'`,
  `DELETE FROM login_attempts WHERE key = 'email:${email}'`,
  `DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE email = '${email}')`
].join('; ')
const run = spawnSync('npx', ['wrangler', 'd1', 'execute', 'DB', '--remote', '--json', '--command', `"${sql}"`], {
  shell: true,
  encoding: 'utf8'
})
let changed = -1
try {
  changed = JSON.parse(run.stdout.slice(run.stdout.indexOf('[')))[0].meta.changes
} catch {
  console.error(run.stdout || run.stderr || 'wrangler did not answer.')
  process.exit(1)
}
if (changed === 1) {
  console.log(`Done. Sign in at https://hydracast.space/signin with ${email} and the new password.`)
} else {
  console.log(`No account has the email ${email}, so nothing was changed.`)
  process.exit(1)
}
