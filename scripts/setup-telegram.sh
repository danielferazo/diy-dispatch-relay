#!/bin/bash
# Telegram Bot setup helper
# Creates bot via @BotFather, saves token to .env

set -e

echo "━━━ Telegram Bot Setup ━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "This script helps you create a Telegram bot for DIY Dispatch."
echo ""
echo "Steps:"
echo "1. Open Telegram and message @BotFather"
echo "2. Send /newbot"
echo "3. Follow prompts - choose a name and username"
echo "4. Copy the bot token it gives you"
echo ""
read -p "Paste your bot token here: " BOT_TOKEN

if [ -z "$BOT_TOKEN" ]; then
    echo "❌ No token provided"
    exit 1
fi

# Test the token
echo ""
echo "🔑 Testing token..."
TEST=$(curl -s "https://api.telegram.org/bot$BOT_TOKEN/getMe")
if echo "$TEST" | grep -q '"ok":true'; then
    BOT_NAME=$(echo "$TEST" | grep -o '"first_name":"[^"]*"' | cut -d'"' -f4)
    echo "✅ Bot verified: @$BOT_NAME"
else
    echo "❌ Invalid token"
    exit 1
fi

# Save to .env
echo ""
echo "💾 Saving to .env..."
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(dirname "$SCRIPT_DIR")"

if [ -f "$PROJECT_DIR/.env" ]; then
    # Update existing
    if grep -q "TELEGRAM_BOT_TOKEN=" "$PROJECT_DIR/.env"; then
        sed -i '' "s/TELEGRAM_BOT_TOKEN=.*/TELEGRAM_BOT_TOKEN=$BOT_TOKEN/" "$PROJECT_DIR/.env"
    else
        echo "TELEGRAM_BOT_TOKEN=$BOT_TOKEN" >> "$PROJECT_DIR/.env"
    fi
else
    echo "TELEGRAM_BOT_TOKEN=$BOT_TOKEN" > "$PROJECT_DIR/.env"
fi

echo "✅ Token saved to .env"
echo ""
echo "Next steps:"
echo "1. Run: ./setup-tunnel.sh"
echo "2. In another terminal: bun run src/index.ts"
echo "3. Message your bot on Telegram!"
