#!/bin/sh
# Runs before every tool call. This plugin's own agents are held to a few tools, and for them
# whatever goes wrong blocks the call (exit 2). For anyone else it only says whether a
# call of the plugin's own tools needs a question: whatever goes wrong there leaves that to Claude.
input=$(cat)
case "$(printf '%s' "$input" | tr -d '[:space:]')" in
  *'"agent_type":"job-applier:'*) ;;
  *'"tool_name":"mcp__plugin_job-applier_tasks__'*)
    printf '%s' "$input" | sh "$(dirname "$0")/run.sh" guard 2>/dev/null
    exit 0
    ;;
  *) exit 0 ;;
esac
printf '%s' "$input" | sh "$(dirname "$0")/run.sh" guard && exit 0
echo 'Job Applier could not check this tool call, so it is blocked.' >&2
exit 2
