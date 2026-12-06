import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { createRoutes, sendJson } from './routes.ts'
import type { App } from './routes.ts'
import { checkRequest } from './security.ts'

export type HttpServerOptions = { port: number; token: string; staticDir: string | null; devOrigin?: string; app: App }

const HOST = '127.0.0.1'

function listen(server: http.Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (err: Error) => {
      server.off('listening', onListening)
      reject(err)
    }
    const onListening = () => {
      server.off('error', onError)
      resolve((server.address() as AddressInfo).port)
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(port, HOST)
  })
}

/**
 * Serve the API and the built UI on 127.0.0.1 only. Tries `port`, then any free port if it is taken.
 * Every request passes checkRequest first and is routed only on the path it returns (R14).
 */
export async function startHttpServer(opts: HttpServerOptions): Promise<{ port: number; close(): Promise<void> }> {
  const routes = createRoutes(opts.app, { staticDir: opts.staticDir })
  let port = 0

  const handle = async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const checked = checkRequest(
      { method: req.method ?? 'GET', url: req.url ?? '', headers: req.headers },
      { port, token: opts.token, devOrigin: opts.devOrigin },
    )
    if (!checked.ok) return sendJson(res, checked.status, { error: checked.message })
    await routes(req, res, { path: checked.path, query: checked.query })
  }

  const server = http.createServer((req, res) => {
    // Nothing a request does may take the process down.
    handle(req, res).catch((err: unknown) => {
      if (res.headersSent) {
        res.destroy()
        return
      }
      console.error('Sennit could not answer a request:', err)
      try {
        sendJson(res, 500, { error: 'Internal error.' })
      } catch {
        res.destroy()
      }
    })
  })

  try {
    port = await listen(server, opts.port)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EADDRINUSE' || opts.port === 0) throw err
    port = await listen(server, 0)
  }
  server.on('error', (err) => console.error('Sennit HTTP server error:', err))

  let closing: Promise<void> | undefined
  return {
    port,
    close() {
      closing ??= new Promise<void>((resolve) => {
        opts.app.hub.closeAll()
        // Open event streams and idle keep-alive sockets would otherwise hold server.close() open.
        server.closeAllConnections()
        server.close(() => resolve())
      })
      return closing
    },
  }
}
