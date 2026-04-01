#!/bin/bash
# Start the full DIY Dispatch Relay stack
# 1. Starts cloudflared tunnel
# 2. Starts relay server
# 3. Starts Telegram bot

set -e

SCRIPT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$SCRIPT_DIR"

# Load .env if it exists
if [ -f .env ]; then
    export $(grep -v '^#' .env | xargs)
fi

# Check required vars
if [ -z "$TOKEN" ]; then
    echo "❌ TOKEN not set in .env"
    echo ""
    echo "Create .env with:"
    echo "  TOKEN=your_random_token"
    echo "  TELEGRAM_BOT_TOKEN=your_telegram_token"
    exit 1
fi

echo "━━━ DIY Dispatch Relay ━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "Relay URL: ${RELAY_URL:-not set (will get from tunnel)}"
echo "Telegram: ${TELEGRAM_BOT_TOKEN:+configured}"
echo ""

# Start cloudflared in background if RELAY_URL not set
if [ -z "$RELAY_URL" ]; then
    echo "🌪️  Starting Cloudflare Tunnel..."
    ./setup-tunnel.sh &
    TUNNEL_PID=$!

    # Wait for tunnel URL
    echo "⏳ Waiting for tunnel URL..."
    sleep 5

    # Poll for URL (max 60s)
    for i in {1..12}; do
        if [ -f /tmp/relay-tunnel-url.txt ]; then
            RELAY_URL=$(cat /tmp/relay-tunnel-url.txt)
            export RELAY_URL
            echo "✅ Tunnel ready: $RELAY_URL"
            break
        fi
        sleep 5
    done

    if [ -z "$RELAY_URL" ]; then
        echo "❌ Could not get tunnel URL"
        exit 1
    fi
fi

echo ""
echo "🚀 Starting relay server..."
bun run src/index.ts
