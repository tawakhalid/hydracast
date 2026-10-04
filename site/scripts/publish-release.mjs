#!/usr/bin/env node
/**
 * Publishes the app build in ../release to the site, for the site's operator.
 *
 *   node scripts/publish-release.mjs
 *
 * Run it from the site folder after `npm run dist` in the app's folder. It
 * uploads the installer and the portable build for the Download buttons, and
 * the installer again under its version with `latest.yml` - which is what
 * copies of Hydracast already installed read to find out there is an update.
 *
 * `latest.yml` goes last: until it lands nobody is told about the new
 * version, so an upload that stops half way leaves everyone on the old one
 * rather than pointing them at a file that is not there.
 */
import { createHash } from 'crypto'
import { existsSync, readFileSync, statSync } from 'fs'
import { spawnSync } from 'child_process'
import path from 'path'
import { fileURLToPath } from 'url'

const BUCKET = 'hydracast-packs'
const release = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'release')
const yml = path.join(release, 'latest.yml')
if (!existsSync(yml)) {
  console.error('There is no build in ../release. Run "npm run dist" in the app folder first.')
  process.exit(1)
}
const text = readFileSync(yml, 'utf8')
const version = /^version:\s*(\d+\.\d+\.\d+)\s*$/m.exec(text)?.[1]
const sha512 = /^sha512:\s*(\S+)\s*$/m.exec(text)?.[1]
const setup = path.join(release, `Hydracast-Setup-${version}.exe`)
const portable = path.join(release, `Hydracast-Portable-${version}.exe`)
if (!version || !sha512 || !existsSync(setup) || !existsSync(portable)) {
  console.error('The build in ../release is incomplete: it needs latest.yml, the installer and the portable build of one version.')
  process.exit(1)
}
// The installer on disk has to be the one latest.yml vouches for, or every update would be refused.
if (createHash('sha512').update(readFileSync(setup)).digest('base64') !== sha512) {
  console.error('The installer does not match latest.yml. Build again with "npm run dist".')
  process.exit(1)
}

function put(key, file, type) {
  process.stdout.write(`Uploading ${key} (${(statSync(file).size / 1024 / 1024).toFixed(1)} MB)... `)
  const run = spawnSync('npx', ['wrangler', 'r2', 'object', 'put', `${BUCKET}/${key}`, '--file', `"${file}"`, '--content-type', type], {
    shell: true,
    encoding: 'utf8'
  })
  if (run.status !== 0) {
    console.log('failed')
    console.error((run.stdout + run.stderr).trim().split('\n').slice(-6).join('\n'))
    console.error('\nNothing has been announced to installed copies. Run this again.')
    process.exit(1)
  }
  console.log('done')
}

// The version being replaced, so its installer can be cleared out afterwards.
// Nobody is sent to it once latest.yml names the new one.
let previous = null
try {
  const live = await fetch('https://hydracast.space/updates/latest.yml', { cache: 'no-store' })
  if (live.ok) previous = /^version:\s*(\d+\.\d+\.\d+)\s*$/m.exec(await live.text())?.[1] ?? null
} catch {
  // Without it the old installer simply stays where it is.
}

console.log(`Publishing Hydracast ${version}\n`)
put(`releases/Hydracast-Setup-${version}.exe`, setup, 'application/octet-stream')
put('releases/Hydracast-Setup.exe', setup, 'application/octet-stream')
put('releases/Hydracast-Portable.exe', portable, 'application/octet-stream')
put('releases/latest.yml', yml, 'text/yaml')
if (previous && previous !== version) {
  process.stdout.write(`Removing releases/Hydracast-Setup-${previous}.exe... `)
  const run = spawnSync('npx', ['wrangler', 'r2', 'object', 'delete', `${BUCKET}/releases/Hydracast-Setup-${previous}.exe`], { shell: true, encoding: 'utf8' })
  console.log(run.status === 0 ? 'done' : 'failed - it is only taking up space, and can be removed by hand')
}
console.log(`\nDone. Installed copies will find ${version} within a few hours, or the next time they start.`)
