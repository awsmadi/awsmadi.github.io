#!/usr/bin/env bash
# Reproduce every figure on awsmadi.github.io from the public record.
#
# Why this exists: the site's premise is "numbers that link to their proof".
# Pull-request counts link to live GitHub searches; the commit counts cannot
# be a search, so this script is their receipt. Run it and compare its table
# with the site's method note.
#
# Method and its limits:
# - PR totals come from the GitHub search API (requires `gh auth`).
# - Commit counts clone each repository bare with --filter=tree:0 (commit
#   metadata only) and count commits authored by awsmadi / Madison Steiner
#   reachable from ANY public branch.
# - Deduplication: commit shas are collected across ALL clones and counted
#   once (sort -u), so a commit visible in two clones (a fork and its
#   upstream) can never count twice. With the default repo set below there
#   is no overlap (the ASH upstream is cloned and has no awsmadi fork; the
#   cloudformation-guard FORK is cloned, not its upstream), so the deduped
#   total equals the per-repo sum.
# - Numbers move: the site states its read date; this script returns today's.
set -euo pipefail

WORK="$(mktemp -d /tmp/awsmadi-count.XXXXXX)"
trap 'rm -rf "${WORK:?}"' EXIT
AUTHOR='awsmadi\|Madison Steiner'

echo "== pull requests (GitHub search API) =="
for q in 'author:awsmadi type:pr' 'author:awsmadi type:pr is:merged'; do
  printf '%-36s' "$q"
  gh api "search/issues?q=${q// /+}" --jq .total_count
  sleep 2
done

echo "== commits authored across all public branches =="
REPOS=(
  awslabs/automated-security-helper
  awsmadi/cloudformation-guard
  awsmadi/turbo-lean
  awsmadi/nix
  awsmadi/aws-cdk awsmadi/aws-cdk-cli awsmadi/jsii awsmadi/mcp
  awsmadi/aws-guard-rules-registry awsmadi/chrome-devtools-mcp
  awsmadi/code-index-mcp awsmadi/deepwiki-rs awsmadi/nix-windows-demo
  awsmadi/rig awsmadi/skillcheck awsmadi/sqlalchemy-redshift
)
: > "$WORK/all-shas"
total=0
for r in "${REPOS[@]}"; do
  name="${r##*/}"
  git clone -q --bare --filter=tree:0 "https://github.com/$r" "$WORK/$name.git"
  git -C "$WORK/$name.git" rev-list --all --author="$AUTHOR" >> "$WORK/all-shas"
  c=$(git -C "$WORK/$name.git" rev-list --all --count --author="$AUTHOR")
  total=$((total + c))
  printf '%-44s %6s\n' "$r" "$c"
done
dedup=$(sort -u "$WORK/all-shas" | wc -l)
printf '%-44s %6s\n' "sum of per-repo counts" "$total"
printf '%-44s %6s\n' "deduplicated by sha (the number of record)" "$dedup"
