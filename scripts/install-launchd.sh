#!/bin/zsh
# Keeps the agency up on this Mac: the office and the Telegram bot start at login and come back after a crash.
# Re-running replaces both agents. Remove with: scripts/install-launchd.sh --remove
set -euo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"
AGENTS="$HOME/Library/LaunchAgents"
LOGS="$HOME/Library/Logs/pixel-agency"
ENV_FILE="$HOME/.pixel-agency.env"
NODE="$(command -v node)"
DOMAIN="gui/$(id -u)"

unload() { launchctl bootout "$DOMAIN/com.doublebusiness.agency.$1" 2>/dev/null || true; }

if [[ "${1:-}" == "--remove" ]]; then
  for n in office bot; do unload $n; rm -f "$AGENTS/com.doublebusiness.agency.$n.plist"; done
  echo "Removed."; exit 0
fi

[[ -f "$ENV_FILE" ]] || { echo "Missing $ENV_FILE (TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID): see docs/AGENCY.md" >&2; exit 1; }
cd "$REPO" && npm run build >/dev/null
mkdir -p "$AGENTS" "$LOGS"

install_one() { # name, command
  local name=$1 cmd=$2 label="com.doublebusiness.agency.$1" out="$AGENTS/com.doublebusiness.agency.$1.plist"
  unload "$name"
  sed -e "s#__LABEL__#$label#g" -e "s#__REPO__#$REPO#g" -e "s#__LOGS__#$LOGS#g" -e "s#__NAME__#$name#g" \
      -e "s#__COMMAND__#$cmd#g" "$REPO/deploy/com.doublebusiness.agency.plist" > "$out"
  plutil -lint "$out" >/dev/null
  launchctl bootstrap "$DOMAIN" "$out"
  echo "Installed $label (logs: $LOGS/$name.log)"
}

# an empty office starts with the founder, who proposes the rest of the team once Ahmed sends /goal
"$NODE" "$REPO/scripts/seed-founder.mjs"
# the office gets no env file: the bot token must not reach the office or the employees it starts
install_one office "exec $NODE $REPO/bin/pixel-office.js --global --no-open"
install_one bot "set -a; source $ENV_FILE; set +a; exec $NODE $REPO/dist/telegram/bot.js"
echo "Check: launchctl print $DOMAIN/com.doublebusiness.agency.office | grep state"
