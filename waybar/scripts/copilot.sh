#!/bin/bash
set -euo pipefail

DATA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/legrand-ai-extender"
BUDGET_FILE="$DATA_DIR/budget.json"
BAR_FILE="$DATA_DIR/bar.txt"

if [[ -r "$BAR_FILE" ]] && grep -q "sign in" "$BAR_FILE" 2>/dev/null; then
    jq -cn '{
        text: "🔑 AI sign in",
        tooltip: "Entra ID session expired.\nLeft-click to open menu and sign in.",
        class: "auth"
    }'
    exit 0
fi

if [[ ! -r "$BUDGET_FILE" ]]; then
    jq -cn '{
        text: "⚡ <span font_family=\"Noto Mono\" foreground=\"#45475a\">━━━━━━━━━━━━</span>",
        tooltip: "No cached Copilot usage yet.\nRight-click to refresh.",
        class: "normal"
    }'
    exit 0
fi

UPDATED_ISO=$(jq -r '.updatedAt // ""' "$BUDGET_FILE" 2>/dev/null || true)
UPDATED_LOCAL="$UPDATED_ISO"
if [[ -n "$UPDATED_ISO" ]]; then
    UPDATED_LOCAL=$(date -d "$UPDATED_ISO" "+%Y-%m-%d %H:%M" 2>/dev/null || echo "$UPDATED_ISO")
fi

jq -c --arg updated "$UPDATED_LOCAL" '
    def commafy:
        tostring
        | split(".")
        | (.[0] | explode | reverse | [range(0; length; 3) as $i | .[$i:$i+3]] | map(implode) | join(",") | explode | reverse | implode);

    def padright($w):
        tostring | if length < $w then . + (" " * ($w - length)) else . end;

    def padleft($w):
        tostring | if length < $w then (" " * ($w - length)) + . else . end;

    (.remaining | if . < 0 then 0 else . end | round) as $rem
    | (.currentUsage | round) as $used
    | (.amount | round) as $amt
    | (if $amt > 0 then (($used / $amt) * 100 | if . > 100 then 100 else . end | round) else 0 end) as $pct
    | (if $rem < 1000 then "low" elif $pct >= 85 then "warn" else "normal" end) as $cls
    | (if $cls == "low" then "#f38ba8" elif $cls == "warn" then "#f9e2af" else "#a6e3a1" end) as $fillColor
    | (($pct * 12 / 100) | round) as $barFilled
    | (12 - $barFilled) as $barEmpty
    | (
        "<span font_family=\"Noto Mono\" foreground=\"\($fillColor)\">" + ("━" * $barFilled) + "</span>"
        + "<span font_family=\"Noto Mono\" foreground=\"#45475a\">" + ("━" * $barEmpty) + "</span>"
      ) as $barMarkup
    | (($pct * 16 / 100) | round) as $ttFilled
    | (("█" * $ttFilled) + ("░" * (16 - $ttFilled))) as $meter
    | (if $rem < 1000 then "Low · eligible for +6,000" else "OK" end) as $state
    | (
        (.usageByModel // [])
        | sort_by(-.amount)
        | map("  \(.model | padright(20)) \(.amount | round | commafy | padleft(7))")
        | join("\n")
      ) as $models
    | {
        text: "⚡ \($barMarkup) \($pct)%",
        tooltip: (
            "AI Credits  ·  \($state)\n"
            + "[\($meter)] \($pct)%\n"
            + "Used:      \($used | commafy) / \($amt | commafy)\n"
            + "Remaining: \($rem | commafy)\n"
            + (if ($models | length) > 0 then "\nThis month by model\n\($models)\n" else "" end)
            + "\nUpdated: \($updated)\n"
            + "Left-click: menu  ·  Right-click: refresh"
        ),
        class: $cls
    }
' "$BUDGET_FILE"
