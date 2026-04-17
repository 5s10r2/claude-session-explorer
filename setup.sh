#!/bin/bash
set -e

echo "=== Claude Session Explorer — Setup ==="
echo ""

# Platform check
if [[ "$OSTYPE" != "darwin"* ]]; then
  echo "WARNING: Session discovery currently supports macOS only."
  echo "On Linux/Windows, only CLI sessions (~/.claude/projects/) will be found."
  echo "Desktop Code, Cowork, and Dispatch sessions require macOS paths."
  echo ""
fi

# Check Node.js version
NODE_VERSION=$(node -v 2>/dev/null | sed 's/v//' | cut -d. -f1)
if [ -z "$NODE_VERSION" ] || [ "$NODE_VERSION" -lt 20 ]; then
  echo "Error: Node.js >= 20 required. Current: $(node -v 2>/dev/null || echo 'not installed')"
  exit 1
fi

# Install dependencies
echo "Installing dependencies..."
npm install

# Build
echo "Building TypeScript..."
npm run build

# Get the absolute path to this directory
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

# Check if Claude Code CLI is available
if command -v claude &> /dev/null; then
  echo ""
  echo "Adding MCP server to Claude Code..."
  claude mcp add claude-session-explorer -- node "$SCRIPT_DIR/dist/index.js" 2>/dev/null || {
    echo ""
    echo "Could not auto-register. Add manually:"
    echo "  claude mcp add claude-session-explorer -- node $SCRIPT_DIR/dist/index.js"
  }
else
  echo ""
  echo "Claude Code CLI not found. Add the MCP server manually:"
  echo "  claude mcp add claude-session-explorer -- node $SCRIPT_DIR/dist/index.js"
fi

echo ""
echo "Setup complete! Restart Claude Code to use the new tools."
echo ""
echo "Available tools:"
echo "  - list_sessions      Browse sessions by type"
echo "  - search_sessions    Full-text search with TF-IDF scoring"
echo "  - read_session       Read a conversation by ID"
echo "  - list_projects      List all projects with session counts"
echo "  - search_by_file     Find sessions that touched a file"
echo "  - get_error_solutions Find past error resolutions"
echo "  - search_plans       Search plan files"
echo "  - get_stats          Health check and metrics"
