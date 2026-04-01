// Telegram Bot integration
// Uses Telegram Bot API (no webhook needed - polling mode)
// npm packages needed: none for polling, we do it manually with fetch

// Environment variables:
// TELEGRAM_BOT_TOKEN - your Telegram bot token from @BotFather
// RELAY_URL - URL of the relay server (e.g., https://xxxx.trycloudflare.com)
// RELAY_TOKEN - token for relay auth

// Behavior:
// 1. On /start - check if relay is connected, show status
// 2. On /connect - poll relay for session status
// 3. On any other message - forward to relay via POST /session/:id/agent/input
// 4. Poll relay SSE stream GET /session/:id/client and display messages
// 5. On /status - show connection status

// Message formatting:
// - Claude Code streaming output: accumulate until \n\n or 500ms silence, then send
// - Code blocks: send as pre-formatted message
// - Errors: send as bold red text
// - End of session: send "Session ended" message

// IMPORTANT: This is a LONG-RUNNING process that:
//   a) Polls Telegram for updates every 2 seconds
//   b) Maintains a SSE connection to the relay for output

// Implement manual polling since we don't want npm dependencies:
// - GET https://api.telegram.org/bot<token>/getUpdates?offset=<update_id+1>&timeout=2
// - Send messages via POST https://api.telegram.org/bot<token>/sendMessage

// Key flow:
// 1. start() -> starts polling Telegram + connecting to relay SSE
// 2. handleUpdate(update) -> processes incoming Telegram messages
// 3. relaySSEHandler(data) -> processes incoming relay output, sends to Telegram

// Use module-level state for simplicity (this is a daemon)
// Handle reconnection gracefully - if relay SSE drops, reconnect with exponential backoff

const TELEGRAM_API = 'https://api.telegram.org/bot'

interface TelegramUpdate {
  update_id: number
  message?: {
    message_id: number
    chat: { id: number }
    text?: string
    entities?: Array<{ type: string; offset: number; length: number }>
  }
}

interface RelaySession {
  id: string
  connected: boolean
  relayConnected: boolean
  lastActivity: number
  outputBuffer: string
  lastOutputTime: number
  sseController?: AbortController
  reconnectAttempts: number
}

// Module-level state
const state = {
  botToken: '',
  relayUrl: '',
  relayToken: '',
  chatId: 0,
  offset: 0,
  running: false,
  relayBackoffMs: 1000,
  maxBackoffMs: 30000,
  sessions: new Map<string, RelaySession>(),
  currentSessionId: 'default',
  outputFlushTimeout: 0,
  pendingOutput: ''
}

// Format text with basic Telegram formatting
function formatMessage(text: string): string {
  // Escape special characters
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

// Send a message to Telegram
async function sendMessage(text: string, parseMode = 'HTML'): Promise<void> {
  if (!state.chatId) {
    console.log('[telegram] No chat ID set, cannot send message')
    return
  }

  const url = `${TELEGRAM_API}${state.botToken}/sendMessage`
  const body = {
    chat_id: state.chatId,
    text: formatMessage(text),
    parse_mode: parseMode
  }

  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    })

    if (!response.ok) {
      const error = await response.text()
      console.error(`[telegram] Send message failed:`, error)
    }
  } catch (e) {
    console.error('[telegram] Send message error:', e)
  }
}

// Send a pre-formatted/code block message
async function sendCodeMessage(text: string): Promise<void> {
  // Wrap in code block
  const formatted = `<pre>${formatMessage(text)}</pre>`
  await sendMessage(formatted)
}

// Send bold text (for errors)
async function sendBoldMessage(text: string): Promise<void> {
  await sendMessage(`<b>${text}</b>`)
}

// Poll Telegram for updates
async function pollTelegram(): Promise<void> {
  if (!state.running) return

  const url = `${TELEGRAM_API}${state.botToken}/getUpdates?offset=${state.offset}&timeout=2`

  try {
    const response = await fetch(url)
    if (!response.ok) {
      console.error(`[telegram] Poll failed: ${response.status}`)
      return
    }

    const data = await response.json() as { ok: boolean; result: TelegramUpdate[] }

    if (data.ok && data.result.length > 0) {
      for (const update of data.result) {
        await handleUpdate(update)
        state.offset = update.update_id + 1
      }
    }
  } catch (e) {
    console.error('[telegram] Poll error:', e)
  }
}

// Handle incoming Telegram update
async function handleUpdate(update: TelegramUpdate): Promise<void> {
  if (!update.message) return

  const message = update.message
  if (!message.text) return

  // Set chat ID from first message
  if (!state.chatId) {
    state.chatId = message.chat.id
    console.log(`[telegram] Chat ID set to: ${state.chatId}`)
  }

  const text = message.text.trim()
  console.log(`[telegram] Received: ${text}`)

  // Handle commands
  if (text === '/start') {
    await handleStart()
  } else if (text === '/connect') {
    await handleConnect()
  } else if (text === '/status') {
    await handleStatus()
  } else if (text === '/disconnect') {
    await handleDisconnect()
  } else {
    await handleForwardToRelay(text)
  }
}

// Handle /start command
async function handleStart(): Promise<void> {
  await sendMessage('DIY Dispatch Relay Bot\n\n')
  await sendMessage('Commands:\n')
  await sendMessage('/start - Show this message\n')
  await sendMessage('/connect - Connect to relay\n')
  await sendMessage('/status - Show connection status\n')
  await sendMessage('/disconnect - Disconnect from relay\n')
  await sendMessage('\nAny other message will be forwarded to the relay.')
}

// Handle /connect command
async function handleConnect(): Promise<void> {
  const sessionId = state.currentSessionId

  // Get or create session
  let session = state.sessions.get(sessionId)
  if (!session) {
    session = {
      id: sessionId,
      connected: false,
      relayConnected: false,
      lastActivity: Date.now(),
      outputBuffer: '',
      lastOutputTime: Date.now(),
      reconnectAttempts: 0
    }
    state.sessions.set(sessionId, session)
  }

  // Check relay status
  try {
    const relayStatus = await checkRelayStatus(sessionId)
    if (relayStatus) {
      session.connected = true
      await sendMessage(`Connected to relay (session: ${sessionId})`)

      // Start SSE connection to relay
      await startRelaySSE(sessionId)
    } else {
      await sendBoldMessage('Relay not available. Use /status for details.')
    }
  } catch (e) {
    await sendBoldMessage(`Connection failed: ${e}`)
  }
}

// Handle /status command
async function handleStatus(): Promise<void> {
  const session = state.sessions.get(state.currentSessionId)

  let status = 'Relay Status\n\n'
  status += `Current session: ${state.currentSessionId}\n`
  status += `Relay URL: ${state.relayUrl || 'not set'}\n`
  status += `Telegram: Connected (polling)\n`

  if (session) {
    status += `Session connected: ${session.connected}\n`
    status += `Relay SSE: ${session.relayConnected ? 'Connected' : 'Disconnected'}\n`
    status += `Last activity: ${new Date(session.lastActivity).toISOString()}\n`
    status += `Reconnect attempts: ${session.reconnectAttempts}\n`
  } else {
    status += 'No active session\n'
  }

  await sendMessage(status)
}

// Handle /disconnect command
async function handleDisconnect(): Promise<void> {
  const sessionId = state.currentSessionId
  const session = state.sessions.get(sessionId)

  if (session) {
    // Close SSE connection
    if (session.sseController) {
      session.sseController.abort()
      session.sseController = undefined
    }
    session.relayConnected = false
    session.connected = false
    state.sessions.delete(sessionId)
  }

  await sendMessage('Disconnected from relay')
}

// Handle forwarding message to relay
async function handleForwardToRelay(text: string): Promise<void> {
  const sessionId = state.currentSessionId

  // Auto-connect if not connected
  let session = state.sessions.get(sessionId)
  if (!session || !session.connected) {
    await handleConnect()
    session = state.sessions.get(sessionId)
  }

  if (!session || !session.connected) {
    await sendBoldMessage('Not connected to relay. Use /connect first.')
    return
  }

  try {
    // Forward to relay
    const url = `${state.relayUrl}/session/${sessionId}/agent/input`
    const body = {
      text,
      source: 'telegram',
      timestamp: Date.now()
    }

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${state.relayToken}`
      },
      body: JSON.stringify(body)
    })

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`)
    }

    session.lastActivity = Date.now()
  } catch (e) {
    console.error(`[telegram] Forward to relay failed:`, e)
    await sendBoldMessage(`Failed to send to relay: ${e}`)
  }
}

// Check relay status
async function checkRelayStatus(sessionId: string): Promise<boolean> {
  try {
    const url = `${state.relayUrl}/status`
    const response = await fetch(url, {
      headers: { 'Authorization': `Bearer ${state.relayToken}` }
    })
    return response.ok
  } catch {
    return false
  }
}

// Start SSE connection to relay for output
async function startRelaySSE(sessionId: string): Promise<void> {
  const session = state.sessions.get(sessionId)
  if (!session) return

  // Close existing connection
  if (session.sseController) {
    session.sseController.abort()
  }

  const controller = new AbortController()
  session.sseController = controller

  const connect = async () => {
    if (!state.running || controller.signal.aborted) return

    try {
      const url = `${state.relayUrl}/session/${sessionId}/client?token=${state.relayToken}`
      console.log(`[telegram] Connecting to relay SSE: ${url}`)

      const response = await fetch(url, {
        signal: controller.signal,
        headers: { 'Accept': 'text/event-stream' }
      })

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`)
      }

      session.relayConnected = true
      session.reconnectAttempts = 0
      state.relayBackoffMs = 1000 // Reset backoff

      console.log(`[telegram] Relay SSE connected`)

      // Read SSE stream
      const reader = response.body?.getReader()
      const decoder = new TextDecoder()
      let buffer = ''

      if (!reader) throw new Error('No response body')

      while (true) {
        const { done, value } = await reader.read()
        if (done) break

        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() || ''

        for (const line of lines) {
          await handleSSELine(sessionId, line)
        }
      }
    } catch (e) {
      if (controller.signal.aborted) {
        console.log('[telegram] Relay SSE aborted')
        return
      }

      session.relayConnected = false
      console.error(`[telegram] Relay SSE error:`, e)

      // Exponential backoff reconnect
      console.log(`[telegram] Reconnecting in ${state.relayBackoffMs}ms...`)
      setTimeout(() => {
        if (state.running && !controller.signal.aborted) {
          session!.reconnectAttempts++
          state.relayBackoffMs = Math.min(state.relayBackoffMs * 2, state.maxBackoffMs)
          connect()
        }
      }, state.relayBackoffMs)
    }
  }

  await connect()
}

// Handle incoming SSE line from relay
async function handleSSELine(sessionId: string, line: string): Promise<void> {
  if (!line.trim() || line.startsWith(':')) return // Skip comments and empty

  // Parse SSE format: "event: type\ndata: json\n\n"
  let eventType = 'message'
  let data = ''

  if (line.startsWith('event:')) {
    eventType = line.slice(6).trim()
    return // Wait for data line
  }

  if (line.startsWith('data:')) {
    data = line.slice(5).trim()
  }

  if (!data) return

  const session = state.sessions.get(sessionId)
  if (!session) return

  console.log(`[telegram] SSE event: ${eventType}`, data)

  switch (eventType) {
    case 'connected':
      await sendMessage('Relay connected')
      break

    case 'output':
      await handleRelayOutput(sessionId, data)
      break

    case 'error':
      await sendBoldMessage(`Relay error: ${data}`)
      break

    case 'session_end':
      await sendMessage('Session ended')
      break

    default:
      // Treat as output
      if (data) {
        await handleRelayOutput(sessionId, data)
      }
  }
}

// Handle relay output - accumulate and flush
async function handleRelayOutput(sessionId: string, data: string): Promise<void> {
  const session = state.sessions.get(sessionId)
  if (!session) return

  try {
    const parsed = JSON.parse(data)
    const text = parsed.text || data

    // Accumulate output
    state.pendingOutput += text
    session.outputBuffer += text
    session.lastOutputTime = Date.now()

    // Clear existing flush timeout
    if (state.outputFlushTimeout) {
      clearTimeout(state.outputFlushTimeout)
    }

    // Check for end marker (\n\n) or code block markers
    const hasEndMarker = state.pendingOutput.includes('\n\n')
    const hasCodeEnd = state.pendingOutput.includes('```')
    const isLongOutput = state.pendingOutput.length > 4000

    if (hasEndMarker || hasCodeEnd || isLongOutput) {
      await flushOutput(sessionId)
    } else {
      // Schedule flush after 500ms of silence
      state.outputFlushTimeout = setTimeout(() => {
        flushOutput(sessionId)
      }, 500) as unknown as number
    }
  } catch (e) {
    // If not JSON, treat as raw text
    state.pendingOutput += data
    session.outputBuffer += data

    // Flush code blocks immediately
    if (data.includes('```')) {
      await flushOutput(sessionId)
    }
  }
}

// Flush accumulated output to Telegram
async function flushOutput(sessionId: string): Promise<void> {
  const session = state.sessions.get(sessionId)
  if (!session || !state.pendingOutput) return

  const output = state.pendingOutput
  state.pendingOutput = ''

  if (state.outputFlushTimeout) {
    clearTimeout(state.outputFlushTimeout)
    state.outputFlushTimeout = 0
  }

  // Detect if output contains code blocks
  if (output.includes('```')) {
    // Send as code block
    const codeContent = output.replace(/```\w*\n?/g, '').trim()
    if (codeContent) {
      await sendCodeMessage(codeContent)
    }
  } else {
    // Send as regular message, truncate if too long
    const truncated = output.length > 4000 ? output.slice(0, 4000) + '...' : output
    if (truncated.trim()) {
      await sendMessage(truncated)
    }
  }
}

// Main polling loop
async function pollingLoop(): Promise<void> {
  console.log('[telegram] Starting polling loop')

  while (state.running) {
    await pollTelegram()

    // Also poll relay output flush periodically
    if (state.pendingOutput) {
      const session = state.sessions.get(state.currentSessionId)
      if (session && Date.now() - session.lastOutputTime > 500) {
        await flushOutput(state.currentSessionId)
      }
    }
  }

  console.log('[telegram] Polling loop ended')
}

// Start the Telegram daemon
export function startTelegram(): void {
  // Initialize from environment
  state.botToken = process.env.TELEGRAM_BOT_TOKEN || ''
  state.relayUrl = process.env.RELAY_URL || ''
  state.relayToken = process.env.RELAY_TOKEN || process.env.TOKEN || ''

  if (!state.botToken) {
    console.error('[telegram] TELEGRAM_BOT_TOKEN not set')
    return
  }

  if (!state.relayUrl) {
    console.error('[telegram] RELAY_URL not set')
    return
  }

  state.running = true
  console.log('[telegram] Starting Telegram bot...')
  console.log(`[telegram] Bot token: ${state.botToken.slice(0, 10)}...`)
  console.log(`[telegram] Relay URL: ${state.relayUrl}`)

  // Start polling loop (this is async but we don't await - it runs forever)
  pollingLoop()

  // Also start relay SSE connections for any existing sessions
  for (const [sessionId, session] of state.sessions) {
    if (session.connected) {
      startRelaySSE(sessionId)
    }
  }
}

// Stop the Telegram daemon
export function stopTelegram(): void {
  state.running = false

  // Close all SSE connections
  for (const session of state.sessions.values()) {
    if (session.sseController) {
      session.sseController.abort()
    }
  }

  console.log('[telegram] Stopped')
}
