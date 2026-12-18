#!/bin/bash
set -euo pipefail

DATA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/legrand-ai-extender"
BUDGET_FILE="$DATA_DIR/budget.json"
PORTAL_URL_FILE="$DATA_DIR/portal-url"
EXTENDER_BIN="$HOME/.local/bin/legrand-copilot-extender"

resolve_portal_url() {
    if [[ -n "${COPILOT_PORTAL_URL:-}" ]]; then
        printf '%s' "$COPILOT_PORTAL_URL"
    elif [[ -r "$PORTAL_URL_FILE" ]]; then
        tr -d '\r\n' < "$PORTAL_URL_FILE"
    fi
}

build_options() {
    printf '↻ Refresh usage now\n'
    printf '➕ Request +6,000 extension\n'
    printf '🔑 Sign in to Entra ID\n'
    printf '🌐 Open AI Portal\n'

    if [[ -r "$BUDGET_FILE" ]] && command -v jq >/dev/null 2>&1; then
        printf '────────────────────────────\n'
        jq -r '
            "Remaining: \((.remaining | round)) / \((.amount | round)) AI Credits (\((if .amount > 0 then ((.currentUsage / .amount) * 100 | round) else 0 end))% used)",
            "Updated: \(.updatedAt)",
            (.usageByModel[]? | "  \(.model): \(.amount | round)")
        ' "$BUDGET_FILE" 2>/dev/null || true
    fi
}

if command -v rofi >/dev/null 2>&1; then
    SELECTED=$(build_options | rofi -dmenu -i -p "Copilot Credits" || true)
else
    SELECTED=$(build_options | dmenu -i -p "Copilot Credits" || true)
fi

case "$SELECTED" in
    "↻ Refresh usage now")
        notify-send -a "Copilot Credits" "Copilot Credits" "Refreshing Copilot usage..." || true
        OUTPUT=$("$EXTENDER_BIN" status 2>&1 || true)
        notify-send -a "Copilot Credits" "Copilot Credits" "$OUTPUT" || true
        ;;
    "➕ Request +6,000 extension")
        notify-send -a "Copilot Credits" "Copilot Credits" "Checking eligibility and requesting extension..." || true
        OUTPUT=$("$EXTENDER_BIN" extend --interactive 2>&1 || true)
        notify-send -a "Copilot Credits" "Copilot Credits" "$OUTPUT" || true
        ;;
    "🔑 Sign in to Entra ID")
        OUTPUT=$("$EXTENDER_BIN" login 2>&1 || true)
        notify-send -a "Copilot Credits" "Copilot Credits" "$OUTPUT" || true
        ;;
    "🌐 Open AI Portal")
        PORTAL_URL=$(resolve_portal_url)
        if [[ -n "$PORTAL_URL" ]]; then
            xdg-open "$PORTAL_URL" >/dev/null 2>&1 &
        else
            notify-send -a "Copilot Credits" "Copilot Credits" "Set COPILOT_PORTAL_URL or $PORTAL_URL_FILE first." || true
        fi
        ;;
esac
