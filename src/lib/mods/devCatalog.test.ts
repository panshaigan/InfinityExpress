// @vitest-environment node
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { IncomingMessage, ServerResponse } from 'node:http'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'vite'
import { expect, it } from 'vitest'
import { devCatalog } from '../../../devCatalog'

it('deletes catalog rows and their components from the current XML without a client snapshot', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ie-dev-catalog-'))
  const data = join(root, 'src', 'data')
  const csvPath = join(data, 'mods.csv')
  const xmlPath = join(data, 'InstallSequence.xml')
  const csv = 'Codename,Name,Version\nfirst,First,1\nsecond,Second,1\n'
  const next = csv.replace('first,First,1\n', '')
  const component = '    <mod id="first"><component id="first:0" /></mod>\r\n'
  const xml = '\uFEFF<?xml version="1.0"?>\r\n<installSequence>\r\n  <base>\r\n'
    + '    <!-- Latest edit on disk -->\r\n' + component
    + '    <component id="second:0" modId="second" />\r\n  </base>\r\n</installSequence>\r\n'

  try {
    await mkdir(data, { recursive: true })
    await Promise.all([writeFile(csvPath, csv), writeFile(xmlPath, xml)])
    const server = await createServer({
      root,
      configFile: false,
      plugins: [devCatalog()],
      optimizeDeps: { noDiscovery: true, include: [] },
      server: { middlewareMode: true, watch: null, ws: false },
    })
    try {
      const save = (method: 'PUT' | 'DELETE', expected: string, updatedCsv = next) => new Promise<{ status: number; body: string }>((resolve, reject) => {
        const request = new IncomingMessage(new Socket())
        request.method = method
        request.url = '/__catalog/mods'
        request.headers = { host: 'localhost', origin: 'http://localhost', 'content-type': 'application/json' }
        request.push(JSON.stringify({ expected, next: updatedCsv }))
        request.push(null)

        const response = new ServerResponse(request)
        response.end = (body = '') => {
          resolve({ status: response.statusCode, body: String(body) })
          return response
        }
        server.middlewares(request, response, (error: unknown) => {
          reject(error ?? new Error('Catalog middleware did not respond'))
        })
      })

      const conflict = await save('DELETE', csv.replace('Second', 'Stale name'))
      expect(conflict.status).toBe(409)
      expect(conflict.body).toContain('mods.csv changed on disk')
      expect(await readFile(csvPath, 'utf8')).toBe(csv)
      expect(await readFile(xmlPath, 'utf8')).toBe(xml)

      const outdatedRequest = await save('PUT', csv)
      expect(outdatedRequest.status).toBe(400)
      expect(await readFile(csvPath, 'utf8')).toBe(csv)
      expect(await readFile(xmlPath, 'utf8')).toBe(xml)

      const response = await save('DELETE', csv)
      expect(response.status, response.body).toBe(204)
      expect(await readFile(csvPath, 'utf8')).toBe(next)
      expect(await readFile(xmlPath, 'utf8')).toBe(xml.replace(component, ''))

      const renamed = next.replace('second,Second', 'new-id,Second')
      const edit = await save('PUT', next, renamed)
      expect(edit.status, edit.body).toBe(204)
      expect(await readFile(csvPath, 'utf8')).toBe(renamed)
      expect(await readFile(xmlPath, 'utf8')).toBe(xml.replace(component, ''))
    } finally {
      await server.close()
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
