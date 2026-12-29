#!/usr/bin/env bash
# Draws the dependencies of one file or folder, for the "graph: …" configs in .vscode/launch.json.
#   scripts/graph.sh focus <file>       what the file imports, and who imports it
#   scripts/graph.sh reaches <folder>   everything that reaches the folder, even transitively
# Needs Graphviz. Overwrites graph.svg (for Chrome) and .vscode/graph.md (for VS Code).
set -euo pipefail
cd "$(dirname "$0")/.."

mode=$1 target=$2
case "$target/" in
  app/* | server/* | src/core/*) ;;
  *)
    echo "Előbb nyiss meg egy fájlt az app/, a server/ vagy a src/core/ alól (most: $target)." >&2
    exit 1
    ;;
esac

# Escaped, because the target is matched as a regular expression ([id].get.ts).
pattern="^$(printf %s "$target" | sed 's/[][().+^$]/\\&/g')"
case "$mode" in
  focus) pattern+='$' ;;
  reaches) pattern+='/' ;;
  *) echo "Unknown mode: $mode" >&2; exit 1 ;;
esac

mise exec -- pnpm exec depcruise app server src/core \
  --include-only '^(app|server|src/core)/' "--$mode" "$pattern" --output-type dot |
  dot -Tsvg -o graph.svg

# VS Code shows an SVG as a picture, without links. In the Markdown preview the links work, if they
# are absolute. The <div> and the missing blank lines keep Markdown from parsing the SVG.
{
  echo '<div>'
  sed -n '/<svg/,$p' graph.svg | sed -e '/^[[:space:]]*$/d' -e "s#xlink:href=\"#&vscode-insiders://file$PWD/#g"
  echo '</div>'
} > .vscode/graph.md

open -a 'Google Chrome' graph.svg
code-insiders -r .vscode/graph.md
