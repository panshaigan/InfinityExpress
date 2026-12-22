import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Plugin } from 'vite'
import { removeModComponents } from './devCatalogXml.ts'
import { parseModsCsv } from './src/lib/mods/loadMods.ts'

export function devCatalog(): Plugin {
  return {
    name: 'dev-catalog',
    apply: 'serve',
    configureServer(server) {
      const file = resolve(server.config.root, 'src/data/mods.csv')
      const xmlFile = resolve(server.config.root, 'src/data/InstallSequence.xml')
      server.middlewares.use('/__catalog/mods', async (req, res) => {
        const { host, origin } = req.headers
        if ((req.method !== 'PUT' && req.method !== 'DELETE') || !host || !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host)
          || origin !== 'http://' + host || req.headers['content-type'] !== 'application/json') {
          res.writeHead(403).end('Catalog writes require the local dev server.')
          return
        }
        try {
          req.setEncoding('utf8')
          let body = ''
          for await (const chunk of req) {
            body += chunk
            if (body.length > 4_000_000) {
              res.writeHead(413).end('Catalog too large.')
              return
            }
          }
          const { expected, next } = JSON.parse(body)
          if (typeof expected !== 'string' || typeof next !== 'string' || !/^\uFEFF?Codename,Name,/.test(next)) {
            res.writeHead(400).end('Invalid mods.csv.')
            return
          }
          // No awaits between comparison and replacement, even with multiple dev tabs.
          const current = readFileSync(file, 'utf8')
          if (current.replace(/^\uFEFF/, '') !== expected.replace(/^\uFEFF/, '')) {
            res.writeHead(409).end('mods.csv changed on disk. Review the latest data and retry.')
            return
          }
          const csv = (current.startsWith('\uFEFF') ? '\uFEFF' : '') + next.replace(/^\uFEFF/, '')
          const currentMods = parseModsCsv(current)
          const nextMods = parseModsCsv(csv)
          const deleting = req.method === 'DELETE'
          if (deleting !== (nextMods.size < currentMods.size)) {
            res.writeHead(400).end('Catalog deletions require a DELETE request. Reload the app and retry.')
            return
          }
          const changes = [{ file, before: current, after: csv }]
          if (deleting) {
            // Apply the deletion to the current XML, even if the app's copy is stale.
            const xml = readFileSync(xmlFile, 'utf8')
            const remaining = new Set([...nextMods.keys()].map(code => code.toLowerCase()))
            const deleted = [...currentMods.keys()].filter(code => !remaining.has(code.toLowerCase()))
            const updatedXml = removeModComponents(xml, deleted)
            if (xml !== updatedXml) changes.push({ file: xmlFile, before: xml, after: updatedXml })
          }
          replaceFiles(changes)
          res.writeHead(204).end()
        } catch (error) {
          res.writeHead(500).end('Could not save catalog files. ' + String(error))
        }
      })
    },
  }
}

function replaceFiles(changes: { file: string; before: string; after: string }[]) {
  const staged = changes.map(change => {
    const prefix = change.file + '.' + randomUUID()
    return { ...change, replacement: prefix + '.new.tmp', backup: prefix + '.old.tmp' }
  })
  const replaced: typeof staged = []
  const recoveryFiles = new Set<string>()
  try {
    for (const change of staged) {
      writeFileSync(change.replacement, change.after, { flag: 'wx' })
      writeFileSync(change.backup, change.before, { flag: 'wx' })
    }
    for (const change of staged) {
      if (readFileSync(change.file, 'utf8') !== change.before) {
        throw new Error('Catalog files changed on disk. Review the latest data and retry.')
      }
      renameSync(change.replacement, change.file)
      replaced.push(change)
    }
  } catch (error) {
    for (const change of replaced.reverse()) {
      try {
        renameSync(change.backup, change.file)
      } catch {
        recoveryFiles.add(change.backup)
      }
    }
    if (recoveryFiles.size) {
      throw new Error(String(error) + ' Restore the original contents from ' + [...recoveryFiles].join(', '))
    }
    throw error
  } finally {
    for (const { replacement, backup } of staged) {
      for (const path of [replacement, backup]) {
        if (recoveryFiles.has(path)) continue
        try { unlinkSync(path) } catch { /* Temporary file already moved or absent. */ }
      }
    }
  }
}
