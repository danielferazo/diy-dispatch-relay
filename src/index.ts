// Entry point - starts both the relay HTTP server AND the Telegram polling daemon
// Import and start relay.ts HTTP server
// Import and start telegram.ts polling daemon
// Keep the process alive

import { startRelay } from './relay.js'
import { startTelegram } from './telegram.js'

// Bun auto-loads .env - no explicit config needed

console.log('🚀 Starting DIY Dispatch Relay...')
console.log(`   Relay URL: ${process.env.RELAY_URL}`)
console.log(`   Telegram bot token: ${process.env.TELEGRAM_BOT_TOKEN ? '✓ set' : '✗ missing'}`)
console.log(`   Auth token: ${process.env.TOKEN ? '✓ set' : '✗ missing'}`)

// Start relay HTTP server
startRelay()

// Start Telegram polling
startTelegram()

console.log('✅ All services started')

// Keep the process alive
// In Bun, we can use Bun.sleep to keep the event loop running
setInterval(() => {
  // Wake up every 30 seconds to check if we should still be running
  // This keeps the event loop alive
}, 30000)

// Handle graceful shutdown
process.on('SIGINT', () => {
  console.log('\n🛑 Shutting down...')
  process.exit(0)
})

process.on('SIGTERM', () => {
  console.log('\n🛑 Shutting down...')
  process.exit(0)
})
