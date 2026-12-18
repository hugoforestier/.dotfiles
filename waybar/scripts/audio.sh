#!/bin/bash
set -euo pipefail

VOLUME_INFO=$(amixer get Master 2>/dev/null || true)
VOLUME=$(echo "$VOLUME_INFO" | grep -o '\[[0-9]*%\]' | head -1 | tr -d '[]%')
MUTED=$(echo "$VOLUME_INFO" | grep -o '\[off\]' || true)
VOLUME="${VOLUME:-0}"

AUDIO_OUTPUT=""
AUDIO_FULL=""
if command -v wpctl >/dev/null 2>&1; then
    AUDIO_FULL=$(wpctl status 2>/dev/null | grep -A 20 "Sinks:" | grep "│.*\*" | head -1 | sed -E 's/.*\*\s+[0-9]+\.\s+(.*)\s+\[vol:.*/\1/' | xargs || true)
    case "$AUDIO_FULL" in
        *"HDMI"*|*"DisplayPort"*) AUDIO_OUTPUT="HDMI" ;;
        *"Analog Stereo"*) AUDIO_OUTPUT=$(echo "$AUDIO_FULL" | sed 's/ Analog Stereo//') ;;
        *"Headphones"*) AUDIO_OUTPUT="HP" ;;
        *"Speaker"*) AUDIO_OUTPUT="SPK" ;;
        *"AirPods"*) AUDIO_OUTPUT="AirPods" ;;
        *"fifine"*) AUDIO_OUTPUT="fifine" ;;
        *) AUDIO_OUTPUT=$(echo "$AUDIO_FULL" | cut -c1-12) ;;
    esac
fi

if [[ -n "$MUTED" ]]; then
    TEXT="✕ MUTE${AUDIO_OUTPUT:+ $AUDIO_OUTPUT}"
    CLS="muted"
else
    TEXT="♪ ${VOLUME}%${AUDIO_OUTPUT:+ $AUDIO_OUTPUT}"
    CLS="normal"
fi

TOOLTIP=$(printf 'Output: %s\nVolume: %s%%\nLeft-click: mute · Right-click: output menu · Scroll: volume' "${AUDIO_FULL:-Default}" "$VOLUME")

jq -cn \
    --arg text "$TEXT" \
    --arg tooltip "$TOOLTIP" \
    --arg class "$CLS" \
    '{text: $text, tooltip: $tooltip, class: $class}'
