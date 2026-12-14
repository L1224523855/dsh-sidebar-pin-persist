import { readFileSync } from 'node:fs'
const YAML = 'D:/DSH_Data/default-workspace/asar-out/dsh/node_modules/yaml/dist/index.js'
const { parseDocument } = await import('file://' + YAML)

const dir = process.argv[2]
const pkg = JSON.parse(readFileSync(dir + '/package.json', 'utf8'))
const problems = []

if (!pkg.name) problems.push('missing name')
if (pkg.exports?.['./client'] === undefined) problems.push('missing ./client export')
if (pkg.exports?.['.'] === undefined) problems.push('missing . export')
if (pkg.dsh?.client?.platform !== 'web') problems.push('dsh.client.platform must be web')
if (pkg.dsh?.bundle?.patch === undefined) problems.push('missing dsh.bundle.patch')
if (!Array.isArray(pkg.dsh?.client?.inject)) problems.push('dsh.client.inject must be an array')

const patchPath = dir + '/' + pkg.dsh.bundle.patch.replace(/^\.\//, '')
const doc = parseDocument(readFileSync(patchPath, 'utf8'), { logLevel: 'silent' })
if (doc.errors.length > 0) problems.push('patch YAML: ' + doc.errors[0].message)
const rows = doc.toJS()
if (!Array.isArray(rows) || rows.length !== 1) problems.push('patch must be a one-element array')
const insert = rows?.[0]?.insert
if (!Array.isArray(insert) || insert.length !== 1) problems.push('patch must insert exactly one row')
const row = insert?.[0] ?? {}
if (row.id !== 'sidebar-pin-persist') problems.push('row id mismatch: ' + row.id)
if (row.name !== pkg.name) problems.push('row name must equal the package name: ' + row.name)

// The client bundle must be the lazy-CJS protocol shape.
const client = readFileSync(dir + '/' + pkg.exports['./client'].replace(/^\.\//, ''), 'utf8')
if (!client.includes('window.__ModuleLoader__.load(')) problems.push('client must call window.__ModuleLoader__.load')
if (!client.includes(`id: '${pkg.name}'`)) problems.push('client module id must equal the package name')
if (/^\s*(import|export)\s/m.test(client)) problems.push('client must not use ESM syntax')

// The host half must export apply and use no browser APIs.
const host = readFileSync(dir + '/' + pkg.exports['.'].replace(/^\.\//, ''), 'utf8')
if (!/export\s+function\s+apply/.test(host)) problems.push('host half must export apply')
if (/window\.|localStorage|document\./.test(host)) problems.push('host half must not touch browser globals')

if (problems.length === 0) console.log('MANIFEST OK')
else { console.log('PROBLEMS:'); for (const p of problems) console.log(' - ' + p); process.exitCode = 1 }
