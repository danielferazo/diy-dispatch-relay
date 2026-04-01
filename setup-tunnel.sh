#!/bin/bash
# Cloudflare Tunnel setup script
# Downloads cloudflared, creates outbound tunnel, outputs URL

set -e

RELAY_PORT=${1:-3000}
TUNNEL_NAME="diy-dispatch-relay"

echo "━━━ Cloudflare Tunnel Setup ━━━━━━━━━━━━━━━━━━━"
echo "Relay port: $RELAY_PORT"
echo ""

# Check if cloudflared is installed
if ! command -v cloudflared &> /dev/null; then
    echo "📦 Installing cloudflared..."
    mkdir -p ~/.cloudflare
    cd ~/.cloudflare

    # Download cloudflared for macOS (darwin)
    if [ "$(uname)" = "Darwin" ]; then
        curl -fsSL https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-darwin-amd64 -o cloudflared
        chmod +x cloudflared
        echo "✅ cloudflared installed to ~/.cloudflare/"
    else
        curl -fsSL https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 -o cloudflared
        chmod +x cloudflared
        echo "✅ cloudflared installed to ~/.cloudflare/"
    fi

    export PATH="$HOME/.cloudflare:$PATH"
else
    echo "✅ cloudflared already installed"
    export PATH="$HOME/.cloudflare:$PATH"
fi

# Create tunnel
echo ""
echo "🔧 Creating Cloudflare Tunnel..."
TUNNEL_OUTPUT=$(cloudflared tunnel --url http://localhost:$RELAY_PORT 2>&1)
echo "$TUNNEL_OUTPUT" | grep -o 'https://[^ ]*trycloudflare.com' | head -1 > /tmp/relay-tunnel-url.txt
TUNNEL_URL=$(cat /tmp/relay-tunnel-url.txt)

echo ""
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
echo "✅ TUNNEL READY!"
echo "   URL: $TUNNEL_URL"
echo ""
echo "Copy this URL and use it as RELAY_URL in your .env"
echo "The tunnel will stay running. Press Ctrl+C to stop."
echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"

# Keep tunnel running
cloudflared tunnel --url http://localhost:$RELAY_PORT
