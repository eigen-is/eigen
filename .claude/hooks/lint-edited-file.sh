#!/usr/bin/env bash
# PostToolUse(Write|Edit): formats and lints the one file just edited; the whole repo costs 15 CPU seconds an edit.
set -uo pipefail

file=$(jq -r '.tool_input.file_path // ""')
root=$(git -C "$(dirname "$file")" rev-parse --show-toplevel 2>/dev/null) || exit 0
# The edited file's own checkout, since a session may edit another worktree; elsewhere there is no Biome config.
[ -d "$root/node_modules/@biomejs/biome" ] || exit 0
cd "$root" && bunx --bun @biomejs/biome check --write --no-errors-on-unmatched "$file" 2>&1 | tail -15
