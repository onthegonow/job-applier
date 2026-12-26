#!/bin/sh
# Runs before every tool call. Only this plugin's own agents are held to a few tools, so any
# other caller leaves here at once. For ours, whatever goes wrong blocks the call (exit 2).
input=$(cat)
case "$(printf '%s' "$input" | tr -d '[:space:]')" in
  *'"agent_type":"job-applier:'*) ;;
  *) exit 0 ;;
esac
printf '%s' "$input" | sh "$(dirname "$0")/run.sh" guard && exit 0
echo 'Job Applier could not check this tool call, so it is blocked.' >&2
exit 2
