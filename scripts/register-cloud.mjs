// Build only. The browser never loads a remote registry or evaluates configuration.
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { validateDeployments } from '../cloud-sites.js'
import { rumConsoles } from '../rum.js'

const [, , input, output] = process.argv
const read = path => readFileSync(path, 'utf8')
const rows = validateDeployments(JSON.parse(read(input)))
for (const site of rows) {
  for (const intake of site.intakes) {
    if (rumConsoles.has(intake) && rumConsoles.get(intake) !== site.console) {
      throw new Error('A known RUM intake cannot be reassigned')
    }
  }
}
const source = read('cloud-sites.js')
const declaration = 'export const deployments = []'
if (!source.includes(declaration)) throw new Error('Cloud registration template missing')
writeFileSync(join(output, 'cloud-sites.js'), source.replace(declaration, () => 'export const deployments = ' + JSON.stringify(rows)))
const manifest = JSON.parse(read('manifest.json'))
// Only opt in builds registered for our unpacked public key. Other distributions
// keep their own identity, and the ordinary ZIP never goes through this script.
const key = read('scripts/unpacked-public-key.txt').trim()
const id = createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex')
  .slice(0, 32).replace(/./g, digit => 'abcdefghijklmnop'[parseInt(digit, 16)])
const unpackedCallback = 'https://' + id + '.chromiumapp.org/browser-xray'
if (rows.some(row => row.redirectUri === unpackedCallback)) {
  if (rows.some(row => row.redirectUri !== unpackedCallback)) throw new Error('Mixed extension IDs in unpacked build')
  manifest.key = key
}
manifest.permissions.push('identity', 'offscreen')
writeFileSync(join(output, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
