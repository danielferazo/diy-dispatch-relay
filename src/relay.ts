import type { SessionState } from './types.js'
import { validateAuth } from './auth.js'

const sessions = new Map<string, SessionState>()
const SESSION_TTL_MS = 2 * 60 * 60 * 1000 // 2 hours
const MAX_SESSIONS = 1

function createSessionId(): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789'
  let id = ''
  const bytes = crypto.getRandomValues(new Uint8Array(12))
  for (let i = 0; i < 12; i++) {
    id += chars[bytes[i]! % chars.length]!
  }
  return id
}

function cleanupExpiredSessions() {
  const now = Date.now()
  for (const [id, session] of sessions) {
    if (now - session.lastActivity > SESSION_TTL_MS) {
      sessions.delete(id)
    }
  }
}

setInterval(cleanupExpiredSessions, 5 * 60 * 1000)

function updateActivity(session: SessionState) {
  session.lastActivity = Date.now()
}

function sseFormat(event: string, data: string): string {
  return `event: ${event}\ndata: ${data}\n\n`
}

export function startRelay() {
  const PORT = parseInt(process.env.PORT || process.env.RELAY_PORT || '3000')
  const BASE_URL = process.env.RELAY_URL || `http://localhost:${PORT}`

  Bun.serve({
    port: PORT,

    fetch(req) {
      const url = new URL(req.url)
      const path = url.pathname

      // Health check (no auth)
      if (path === '/health') {
        return Response.json({ status: 'ok', sessions: sessions.size })
      }

      // Auth check for /api/* routes
      if (path.startsWith('/api/') && !validateAuth(req)) {
        return Response.json({ error: 'Unauthorized', code: 401 }, { status: 401 })
      }

      // Status endpoint
      if (path === '/status' && req.method === 'GET') {
        const token = req.headers.get('Authorization')?.replace('Bearer ', '')
        if (token !== (process.env.TOKEN || process.env.RELAY_TOKEN)) {
          return Response.json({ error: 'Unauthorized' }, { status: 401 })
        }
        return Response.json({
          status: 'running',
          sessions: sessions.size,
          uptime: process.uptime(),
        })
      }

      // POST /api/session/start - create new session
      if (path === '/api/session/start' && req.method === 'POST') {
        if (sessions.size >= MAX_SESSIONS) {
          return Response.json(
            { error: 'Max sessions reached', code: 503 },
            { status: 503 }
          )
        }

        const id = createSessionId()
        const session: SessionState = {
          id,
          createdAt: Date.now(),
          lastActivity: Date.now(),
          agentConnected: false,
          clientConnected: false,
          inputQueue: [],
          outputBuffer: '',
        }
        sessions.set(id, session)

        return Response.json({
          sessionId: id,
          url: `${BASE_URL}/api/session/${id}`,
        })
      }

      // GET /api/session/:id/agent - SSE stream for Claude Code
      const agentMatch = path.match(/^\/api\/session\/([^/]+)\/agent$/)
      if (agentMatch && req.method === 'GET') {
        const id = agentMatch[1]!
        const session = sessions.get(id)

        if (!session) {
          return Response.json({ error: 'Session not found', code: 404 }, { status: 404 })
        }

        if (session.agentConnected) {
          return Response.json({ error: 'Agent already connected', code: 409 }, { status: 409 })
        }

        session.agentConnected = true
        updateActivity(session)

        const encoder = new TextEncoder()
        let pollInterval: Timer

        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(
              sseFormat('connected', JSON.stringify({ sessionId: id }))
            ))

            pollInterval = setInterval(() => {
              const s = sessions.get(id)
              if (!s) {
                clearInterval(pollInterval)
                controller.close()
                return
              }

              updateActivity(s)

              if (s.inputQueue.length > 0) {
                const input = s.inputQueue.shift()!
                controller.enqueue(encoder.encode(
                  sseFormat('input', JSON.stringify({ content: input }))
                ))
              }
            }, 500)

            const heartbeat = setInterval(() => {
              try {
                controller.enqueue(encoder.encode(': heartbeat\n\n'))
              } catch {
                clearInterval(heartbeat)
              }
            }, 30000)
          },
          cancel() {
            clearInterval(pollInterval)
            const s = sessions.get(id)
            if (s) s.agentConnected = false
          }
        })

        return new Response(stream, {
          headers: {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            'Connection': 'keep-alive',
          }
        })
      }

      // POST /api/session/:id/agent/input - receive input from mobile
      const inputMatch = path.match(/^\/api\/session\/([^/]+)\/agent\/input$/)
      if (inputMatch && req.method === 'POST') {
        const id = inputMatch[1]!
        const session = sessions.get(id)

        if (!session) {
          return Response.json({ error: 'Session not found', code: 404 }, { status: 404 })
        }

        req.text().then(content => {
          try {
            const body = JSON.parse(content)
            const text = body.content || body.text || body.message || ''
            if (text) session.inputQueue.push(text)
          } catch {
            if (content) session.inputQueue.push(content)
          }
          updateActivity(session)
        }).catch(() => {})

        return Response.json({ ok: true })
      }

      // POST /api/session/:id/agent/output - receive output from Claude Code
      const outputMatch = path.match(/^\/api\/session\/([^/]+)\/agent\/output$/)
      if (outputMatch && req.method === 'POST') {
        const id = outputMatch[1]!
        const session = sessions.get(id)

        if (!session) {
          return Response.json({ error: 'Session not found', code: 404 }, { status: 404 })
        }

        req.text().then(content => {
          try {
            const body = JSON.parse(content)
            session.outputBuffer += body.text || ''
          } catch {
            session.outputBuffer += content
          }
          updateActivity(session)
        }).catch(() => {})

        return Response.json({ ok: true })
      }

      // GET /api/session/:id/client - SSE stream for mobile client
      const clientMatch = path.match(/^\/api\/session\/([^/]+)\/client$/)
      if (clientMatch && req.method === 'GET') {
        const id = clientMatch[1]!
        const session = sessions.get(id)

        if (!session) {
          return Response.json({ error: 'Session not found', code: 404 }, { status: 404 })
        }

        const encoder = new TextEncoder()
        let heartbeat: Timer

        const stream = new ReadableStream({
          start(controller) {
            session.clientConnected = true
            updateActivity(session)

            if (session.outputBuffer) {
              controller.enqueue(encoder.encode(
                sseFormat('output', JSON.stringify({ text: session.outputBuffer }))
              ))
              session.outputBuffer = ''
            }

            heartbeat = setInterval(() => {
              try {
                controller.enqueue(encoder.encode(': heartbeat\n\n'))
              } catch {
                clearInterval(heartbeat)
              }
            }, 30000)
          },
          cancel() {
            clearInterval(heartbeat)
            const s = sessions.get(id)
            if (s) s.clientConnected = false
          }
        })

        return new Response(stream, {
          headers: {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            'Connection': 'keep-alive',
          }
        })
      }

      // POST /api/session/:id/client/connect - mobile client registers
      const connectMatch = path.match(/^\/api\/session\/([^/]+)\/client\/connect$/)
      if (connectMatch && req.method === 'POST') {
        const id = connectMatch[1]!
        const session = sessions.get(id)

        if (!session) {
          return Response.json({ error: 'Session not found', code: 404 }, { status: 404 })
        }

        session.clientConnected = true
        updateActivity(session)
        return Response.json({ ok: true })
      }

      // POST /api/session/:id/client/send - mobile client sends message
      const sendMatch = path.match(/^\/api\/session\/([^/]+)\/client\/send$/)
      if (sendMatch && req.method === 'POST') {
        const id = sendMatch[1]!
        const session = sessions.get(id)

        if (!session) {
          return Response.json({ error: 'Session not found', code: 404 }, { status: 404 })
        }

        req.text().then(content => {
          try {
            const body = JSON.parse(content)
            const text = body.content || body.message || ''
            if (text) session.inputQueue.push(text)
          } catch {
            if (content) session.inputQueue.push(content)
          }
          updateActivity(session)
        }).catch(() => {})

        return Response.json({ ok: true })
      }

      // DELETE /api/session/:id/end - end session
      const endMatch = path.match(/^\/api\/session\/([^/]+)\/end$/)
      if (endMatch && req.method === 'DELETE') {
        const id = endMatch[1]!

        if (!sessions.has(id)) {
          return Response.json({ error: 'Session not found', code: 404 }, { status: 404 })
        }

        sessions.delete(id)
        return Response.json({ ok: true })
      }

      // GET /api/session/:id/status - session status
      const statusMatch = path.match(/^\/api\/session\/([^/]+)\/status$/)
      if (statusMatch && req.method === 'GET') {
        const id = statusMatch[1]!
        const session = sessions.get(id)

        if (!session) {
          return Response.json({ error: 'Session not found', code: 404 }, { status: 404 })
        }

        return Response.json({
          id: session.id,
          agentConnected: session.agentConnected,
          clientConnected: session.clientConnected,
          inputQueueLength: session.inputQueue.length,
          createdAt: session.createdAt,
          lastActivity: session.lastActivity,
        })
      }

      return Response.json({ error: 'Not found', code: 404 }, { status: 404 })
    },
  })

  console.log(`🔌 Relay listening on port ${PORT}`)
}
