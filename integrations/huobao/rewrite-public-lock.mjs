import fs from 'node:fs'

const KNOWN_UPSTREAM_MIRRORS = new Set(['packages.aliyun.com'])
const PUBLIC_REGISTRY = 'registry.npmjs.org'

const file = process.argv[2]
const lock = JSON.parse(fs.readFileSync(file, 'utf8'))
let rewritten = 0
for (const [name, entry] of Object.entries(lock.packages || {})) {
  if (!entry || typeof entry.resolved !== 'string') continue
  if (!/^https?:\/\//.test(entry.resolved)) continue
  let host
  try {
    host = new URL(entry.resolved).hostname
  } catch {
    throw new Error(`refusing malformed resolved URL for ${name}`)
  }
  if (host === PUBLIC_REGISTRY) continue
  if (!KNOWN_UPSTREAM_MIRRORS.has(host)) {
    throw new Error(`refusing unknown non-public resolved host for ${name}: ${host}`)
  }
  if (typeof entry.integrity !== 'string' || !entry.integrity.trim()) {
    throw new Error(`refusing to replace ${name} without original integrity`)
  }
  delete entry.resolved
  rewritten += 1
}
fs.writeFileSync(file, JSON.stringify(lock, null, 2))
process.stdout.write(String(rewritten))
