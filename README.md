# DIY Dispatch Relay

A lightweight relay server that bridges your mobile device to a running Claude Code session on your Mac — replacing Anthropic's Dispatch infrastructure with something you own and control.

## Architecture

```
Telegram ←→ Relay Server ←→ Claude Code (your Mac)
                ↑
        Cloudflare Tunnel
        (no ports opened!)
```

## What This Does

You already have Claude Code running on your Mac. DIY Dispatch Relay lets you access it from your phone through Telegram — no Max subscription required.

- Your Mac initiates an outbound connection to Cloudflare
- Your phone connects to the same Cloudflare edge
- Messages flow through the relay without opening any ports

## Prerequisites

- [Bun runtime](https://bun.sh) (v1.0+)
- [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) (`cloudflared`)
- A Telegram bot (created via [@BotFather](https://t.me/BotFather))

## Quick Setup

### 1. Create Telegram Bot

```bash
./scripts/setup-telegram.sh
```

Or manually:
1. Open Telegram → search **@BotFather**
2. Send `/newbot`
3. Follow the prompts — pick a name and username
4. Copy the token it gives you

### 2. Configure

```bash
# Install dependencies
bun install

# Copy environment template
cp .env.example .env

# Edit .env with your tokens:
# - TOKEN: run `openssl rand -hex 32` to generate
# - TELEGRAM_BOT_TOKEN: from BotFather
# - RELAY_URL: we'll get this from the tunnel
```

### 3. Start

```bash
# Terminal 1: Cloudflare Tunnel (creates outbound connection)
./setup-tunnel.sh

# Terminal 2: Relay server + Telegram bot
bun run src/index.ts
```

The tunnel script outputs your relay URL. Add it to `.env` as `RELAY_URL`.

### 4. Use

1. Open Telegram → message your bot
2. Type `/status` to check connection
3. Send any message to forward to Claude Code

## How It Works

| Component | Role |
|-----------|------|
| **Cloudflare Tunnel** | Creates outbound HTTPS connection from your Mac to Cloudflare edge. No inbound ports needed. |
| **Relay Server** | Bun HTTP server that manages sessions and routes messages |
| **Telegram Bot** | Long-polls Telegram for messages, forwards to relay, displays output |

### Message Flow

```
You (Telegram) → Bot → Relay → Claude Code
Claude Code → Relay → Bot → Telegram (you)
```

## Commands

| Command | Description |
|---------|-------------|
| `/start` | Show help |
| `/connect` | Connect to relay session |
| `/status` | Show connection status |
| `/disconnect` | End session |
| (any text) | Forward to Claude Code |

## Security

- **Outbound only**: Your Mac never exposes ports
- **TLS**: All traffic encrypted via Cloudflare
- **Bearer token**: Auth on all relay endpoints
- **Session TTL**: Sessions expire after 2 hours
- **One session**: Only one active Claude Code session at a time

## Project Structure

```
src/
  relay.ts      # Core SSE relay server
  telegram.ts   # Telegram bot polling daemon
  auth.ts       # Token validation
  types.ts      # Shared types
  index.ts      # Entry point
scripts/
  setup-tunnel.sh   # Cloudflare Tunnel setup
  setup-telegram.sh # Telegram bot helper
  start.sh         # Full stack startup
.env.example
README.md
Dockerfile
```

## Troubleshooting

**Telegram not connecting?**
- Check your bot token is correct in `.env`
- Make sure you started the relay with `bun run src/index.ts`

**Cloudflare Tunnel URL not appearing?**
- Check cloudflared is installed: `which cloudflared`
- Try running tunnel manually: `cloudflared tunnel --url http://localhost:3000`

**Claude Code not responding?**
- The relay queues messages — Claude Code polls every 500ms
- Check relay logs for session status

## License

MIT
