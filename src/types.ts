export interface SessionState {
  id: string
  createdAt: number
  lastActivity: number
  agentConnected: boolean
  clientConnected: boolean
  inputQueue: string[]
  outputBuffer: string
}

export interface AgentMessage {
  type: 'input' | 'output' | 'error' | 'end' | 'connected'
  content?: string
  sessionId: string
}

export interface ClientMessage {
  type: 'connect' | 'input'
  sessionId: string
  content?: string
}

export interface ApiError {
  error: string
  code: number
}
