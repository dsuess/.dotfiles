#!/bin/sh
# Classify each fixture with the local Claude override instead of the deployed manifest.
set -eu
dir=$(cd "$(dirname "$0")" && pwd)
config=$(mktemp -d)
trap 'rm -rf "$config"' EXIT
mkdir -p "$config/herdr/agent-detection"
cp "$dir/../claude.toml" "$config/herdr/agent-detection/claude.toml"
status=0
while read -r fixture state rule; do
  out=$(XDG_CONFIG_HOME="$config" herdr agent explain --file "$dir/$fixture.txt" --agent claude)
  case "$out" in *"$config/herdr/agent-detection/claude.toml"*) ;; *) echo "FAIL $fixture: override not loaded"; status=1; continue ;; esac
  got_state=$(printf '%s\n' "$out" | sed -n 's/^state: //p')
  got_rule=$(printf '%s\n' "$out" | sed -n 's/^rule: \([^ ]*\).*/\1/p')
  if [ "$got_state" = "$state" ] && [ "$got_rule" = "$rule" ]; then
    echo "ok   $fixture: $state ($rule)"
  else
    echo "FAIL $fixture: expected $state ($rule), got $got_state (${got_rule:-none})"; status=1
  fi
done <<'CASES'
goal-shell working goal_background_work_working
goal-shells-agents working goal_background_work_working
goal-agent-row working goal_background_work_working
goal-no-background idle live_prompt_box
shell-without-goal idle live_prompt_box
stale-goal-in-transcript idle live_prompt_box
goal-shell-typed-prompt idle live_prompt_box
goal-shell-permission blocked bash_permission_prompt
CASES
exit $status
