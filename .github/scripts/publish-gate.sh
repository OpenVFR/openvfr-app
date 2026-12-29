#!/usr/bin/env bash
# Questions .github/workflows/publish-update.yml asks before a publish. Needs gh (GH_TOKEN), git, GITHUB_REPOSITORY.
#
#   publish-gate.sh last-published
#       commit of the last automatic run that really published (empty: none found). A run that decided not to publish ends green too, and
#       must not count: its app code would be taken for published and never go out.
#   publish-gate.sh hold <sha> <since>
#       why the automatic publish of <sha>, decided at <since> (ISO time), must not go out; empty = go. While another publish runs it
#       waits (at most WAIT_MIN minutes), outside the concurrency group: <sha> is main's head, so it should be the last one.
#   publish-gate.sh crash-checked <sha>
#       a run of the last CHECKED_DAYS days whose crash check passed on exactly <sha> (empty: none found). Not older: the build
#       environment (EAS) can change without a commit.
set -euo pipefail

repo="repos/$GITHUB_REPOSITORY"
runs="$repo/actions/workflows/publish-update.yml/runs"
# An API call that fails must not read as "nothing there": the caller would then publish.
api() { gh api "$@" || { echo "::error::GitHub API call failed: $1" >&2; exit 1; }; }
published() {
  local yes
  yes=$(api "$repo/actions/runs/$1/jobs?per_page=100" --jq 'any(.jobs[]; (.name | test("App update")) and .conclusion == "success")') || exit 1
  [ "$yes" = true ]
}

last_published() {
  local id sha list
  list=$(api "$runs?branch=main&event=workflow_run&status=success&per_page=20" --jq '.workflow_runs[] | "\(.id) \(.head_sha)"') || exit 1
  while read -r id sha; do
    { [ -z "$id" ] || [ "$id" = "${GITHUB_RUN_ID:-}" ]; } && continue
    if published "$id"; then echo "$sha"; return; fi
  done <<< "$list"
}

# The run itself need not have succeeded, only its check: the same commit is the same app.
crash_checked() {
  local id list yes since
  since=$(date -u -d "${CHECKED_DAYS:-7} days ago" +%Y-%m-%d)
  list=$(api "$runs?head_sha=$1&created=%3E%3D$since&per_page=20" --jq '.workflow_runs[].id') || exit 1
  for id in $list; do
    [ "$id" != "${GITHUB_RUN_ID:-}" ] || continue
    yes=$(api "$repo/actions/runs/$id/jobs?per_page=100" --jq 'any(.jobs[]; (.name | startswith("Crash check")) and .conclusion == "success")') || exit 1
    if [ "$yes" = true ]; then echo "$id"; return; fi
  done
}

# Runs that hold the `app-updates` group or will want it. A manual run counts from its start, its crash check included: nothing replaces
# it, and GitHub keeps one waiting job per group, so queueing behind it could cancel it. An automatic one only once it publishes: before
# that it asks here itself. Store builds count with their publish job.
busy() {
  local wf st id event title n list total=0
  for wf in publish-update.yml build-android.yml build-ios.yml; do
    for st in in_progress queued waiting pending requested; do
      list=$(api "$repo/actions/workflows/$wf/runs?status=$st&per_page=50" --jq '.workflow_runs[] | "\(.id) \(.event) \(.display_title)"') || exit 1
      while read -r id event title; do
        { [ -z "$id" ] || [ "$id" = "${GITHUB_RUN_ID:-}" ]; } && continue
        if [ "$wf" = publish-update.yml ] && [ "$event" = workflow_dispatch ]; then
          case "$title" in *': check-key '*) n=0 ;; *) n=1 ;; esac
        else
          n=$(api "$repo/actions/runs/$id/jobs?per_page=100" --jq '[.jobs[] | select((.name | test("App update")) and .status != "completed")] | length') || exit 1
        fi
        total=$((total + n))
      done <<< "$list"
    done
  done
  echo "$total"
}

# A person rolled staging back since: that is what staging should have. (A manual publish is main at that time, never newer than this
# one.) The run name says what a run did (`run-name` in the workflow).
rolled_back_since() {
  local id title list
  list=$(api "$runs?event=workflow_dispatch&status=success&per_page=20" --jq ".workflow_runs[] | select(.updated_at >= \"$1\") | \"\\(.id) \\(.display_title)\"") || exit 1
  while read -r id title; do
    [ -z "$id" ] && continue
    case "$title" in *': '*' production'|*': publish '*|*': cleanup '*|*': check-key '*) continue ;; esac
    if published "$id"; then echo "$id"; return; fi
  done <<< "$list"
}

hold() {
  local head other n until=$((SECONDS + ${WAIT_MIN:-80} * 60))
  while :; do
    head=$(git ls-remote "https://github.com/$GITHUB_REPOSITORY.git" refs/heads/main | cut -f1)
    [ -n "$head" ] || { echo "::error::could not read main's head" >&2; exit 1; }
    if [ "$head" != "$1" ]; then echo "main moved on to \`${head:0:10}\`, whose own run publishes."; return; fi
    other=$(rolled_back_since "$2") || exit 1
    if [ -n "$other" ]; then echo "staging was rolled back meanwhile (run $other). The next push to main, or a manual publish on main, updates it."; return; fi
    n=$(busy) || exit 1
    [ "$n" -gt 0 ] || return 0
    if [ "$SECONDS" -ge "$until" ]; then echo "another app update publish or store build is still running or waiting. The next push to main, or a manual publish on main, updates staging."; return; fi
    sleep "${POLL_S:-120}"   # some 18 API calls per round, 1,000 an hour allowed
  done
}

case "${1:-}" in
  last-published) last_published ;;
  hold) hold "$2" "$3" ;;
  crash-checked) crash_checked "$2" ;;
  *) echo "usage: publish-gate.sh last-published | hold <sha> <since> | crash-checked <sha>" >&2; exit 2 ;;
esac
