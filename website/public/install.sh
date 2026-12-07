#!/usr/bin/env sh
set -eu

TIDE_HOME="${TIDE_HOME:-$HOME/.tide/src}"
BIN_DIR="${TIDE_BIN_DIR:-$HOME/.local/bin}"

echo "Installing Tide to $TIDE_HOME ..."

if ! command -v bun >/dev/null 2>&1; then
  echo "error: bun is required (https://bun.sh)" >&2
  exit 1
fi

if ! command -v git >/dev/null 2>&1; then
  echo "error: git is required" >&2
  exit 1
fi

mkdir -p "$(dirname "$TIDE_HOME")" "$BIN_DIR"

if [ -d "$TIDE_HOME/.git" ]; then
  git -C "$TIDE_HOME" pull --ff-only --quiet
else
  git clone --depth 1 --quiet https://github.com/TimiBolu/tide.git "$TIDE_HOME"
fi

printf '#!/bin/sh\nexec bun "%s/src/cli.ts" "$@"\n' "$TIDE_HOME" > "$BIN_DIR/tide"
printf '#!/bin/sh\nexec bun "%s/src/lsp.ts" "$@"\n' "$TIDE_HOME" > "$BIN_DIR/tide-lsp"
chmod +x "$BIN_DIR/tide" "$BIN_DIR/tide-lsp"

echo "Installed tide and tide-lsp to $BIN_DIR"
if ! command -v odin >/dev/null 2>&1; then
  echo "Note: install Odin (https://odin-lang.org) for native binary compilation."
fi
echo "Run 'tide --help' to get started."
