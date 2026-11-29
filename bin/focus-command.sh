#!/bin/sh
# focus-command.sh - ask the running omarchy-focus panel to do something.
#
# Used by notification buttons, and handy for keybindings, e.g. in Hyprland:
#   bind = SUPER CTRL, F, exec, sh ~/.config/omarchy/plugins/io.github.marcosconci1.omarchy-focus/bin/focus-command.sh finish
#
# Writes one small JSON request atomically; every monitor's panel watches the
# file and exactly one of them acts on it. Requests older than two minutes
# are ignored, so a leftover file never fires after a restart. Notification
# buttons add the session's start time; the panel ignores a request for a
# session that is no longer running.
set -eu

case "${1:-}" in
  finish | finish-away | snooze | start-break | start-focus) ;;
  *)
    echo "usage: focus-command.sh finish|finish-away|snooze|start-break|start-focus" >&2
    exit 2
    ;;
esac

session=null
if [ $# -ge 2 ]; then
  case "$2" in
    '' | *[!0-9]* | 0*)
      echo "focus-command.sh: session must be a positive number" >&2
      exit 2
      ;;
  esac
  session=$2
fi

dir="$HOME/.local/state/omarchy"
mkdir -p "$dir"
tmp="$dir/.omarchy-focus-command.$$"
printf '{"action":"%s","session":%s,"t":%s,"id":"%s-%s"}\n' "$1" "$session" "$(date +%s)" "$(date +%s%N)" "$$" > "$tmp"
mv -f "$tmp" "$dir/omarchy-focus-command.json"
