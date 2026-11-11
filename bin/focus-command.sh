#!/bin/sh
# focus-command.sh - ask the running omarchy-focus panel to do something.
#
# Used by notification buttons, and handy for keybindings, e.g. in Hyprland:
#   bind = SUPER CTRL, F, exec, sh ~/.config/omarchy/plugins/io.github.marcosconci.omarchy-focus/bin/focus-command.sh finish
#
# Writes one small JSON request atomically; every monitor's panel watches the
# file and exactly one of them acts on it. Requests older than two minutes
# are ignored, so a leftover file never fires after a restart.
set -eu

case "${1:-}" in
  finish | finish-away | snooze | start-break | start-focus) ;;
  *)
    echo "usage: focus-command.sh finish|finish-away|snooze|start-break|start-focus" >&2
    exit 2
    ;;
esac

dir="$HOME/.local/state/omarchy"
mkdir -p "$dir"
tmp="$dir/.omarchy-focus-command.$$"
printf '{"action":"%s","t":%s,"id":"%s-%s"}\n' "$1" "$(date +%s)" "$(date +%s%N)" "$$" > "$tmp"
mv -f "$tmp" "$dir/omarchy-focus-command.json"
