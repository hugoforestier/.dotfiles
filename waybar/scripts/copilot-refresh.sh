#!/bin/bash
set -euo pipefail

EXTENDER_BIN="$HOME/.local/bin/legrand-copilot-extender"
notify-send -a "Copilot Credits" "Copilot Credits" "Refreshing Copilot usage..." || true
OUTPUT=$("$EXTENDER_BIN" status 2>&1 || true)
notify-send -a "Copilot Credits" "Copilot Credits" "$OUTPUT" || true
