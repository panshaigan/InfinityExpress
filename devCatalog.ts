import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Plugin } from 'vite'

export function devCatalog(): Plugin {
  return {
    name: 'dev-catalog',
    apply: 'serve',
    configureServer(server) {
      const file = resolve(server.config.root, 'src/data/mods.csv')
      server.middlewares.use('/__catalog/mods', async (req, res) => {
        const { host, origin } = req.headers
        if (req.method !== 'PUT' || !host || !/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host)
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
          if (typeof next !== 'string' || !/^\uFEFF?Codename,Name,/.test(next)) {
            res.writeHead(400).end('Invalid mods.csv.')
            return
          }
          // No awaits between comparison and replacement, even with multiple dev tabs.
          const current = readFileSync(file, 'utf8')
          if (current.replace(/^\uFEFF/, '') !== expected.replace(/^\uFEFF/, '')) {
            res.writeHead(409).end('mods.csv changed on disk. Review the latest data and retry.')
            return
          }
          const tmp = file + '.' + randomUUID() + '.tmp'
          try {
            writeFileSync(tmp, (current.startsWith('\uFEFF') ? '\uFEFF' : '') + next.replace(/^\uFEFF/, ''), { flag: 'wx' })
            renameSync(tmp, file)
          } catch (error) {
            try { unlinkSync(tmp) } catch { /* No temporary file created. */ }
            throw error
          }
          res.writeHead(204).end()
        } catch (error) {
          res.writeHead(500).end('Could not save mods.csv. ' + String(error))
        }
      })
    },
  }
}
