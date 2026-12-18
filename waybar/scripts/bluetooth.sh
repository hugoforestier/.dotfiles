#!/bin/bash
set -euo pipefail

if ! command -v bluetoothctl >/dev/null 2>&1; then
    jq -cn '{text: "", tooltip: "Bluetooth unavailable", class: "off"}'
    exit 0
fi

BT_POWER=$(bluetoothctl show 2>/dev/null | awk '/Powered:/ {print $2; exit}' || true)
if [[ "$BT_POWER" == "yes" ]]; then
    CONNECTED=$(bluetoothctl devices Connected 2>/dev/null | sed 's/^Device [^ ]* //' || true)
    if [[ -n "$CONNECTED" ]]; then
        TOOLTIP=$(printf 'Bluetooth: On\nConnected:\n%s\n\nLeft-click: Bluetooth menu' "$CONNECTED")
        jq -cn \
            --arg tooltip "$TOOLTIP" \
            '{text: "● BT", tooltip: $tooltip, class: "connected"}'
    else
        jq -cn '{text: "● BT", tooltip: "Bluetooth: On (no device connected)\n\nLeft-click: Bluetooth menu", class: "on"}'
    fi
else
    jq -cn '{text: "○ BT", tooltip: "Bluetooth: Off\n\nLeft-click: Bluetooth menu", class: "off"}'
fi
