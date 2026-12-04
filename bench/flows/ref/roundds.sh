#!/usr/bin/env bash
# One round on the BENCH daemon (~/.paseo-bench), never the user's own.
# ARM=b (default): Paseo + Faro, lead on opencode/opencode-go/deepseek-v4.1-flash@max.
# ARM=a: plain OpenCode (`opencode run`), SAME model and max variant, single agent.
# Usage: ARM=b PAR=3 setsid nohup ./roundds.sh <round> <task>... > runs/<round>.log 2>&1 &
set -u
ARM=${ARM:-b}
export PATH="$HOME/.local/share/mise/installs/node/26.13.0/bin:$HOME/.local/bin:$PATH"
BENCH_HOME="$HOME/.paseo-bench"
export PASEO_HOME="$BENCH_HOME"
cd "$(dirname "$0")"
KATAS="$HOME/Work/katas"
ROUND=${1:-}
if [ -z "$ROUND" ]; then echo "usage: ARM=a|b ./roundds.sh <round> <task>..." >&2; exit 2; fi
shift
OUT="runs/$ROUND"
mkdir -p "$OUT"
PROMPT='Complete the task described in TASK.md in this directory. Work autonomously until it is completely done: nobody will answer questions. Finish with a short summary of what you did.'
LIMIT_S=$((60 * 60))
SETTLE_S=150
PAR=${PAR:-3}
MODEL='opencode-go/deepseek-v4.1-flash'
MODEL_REF="${MODEL}#max"
declare -A SHORT=([t1-cron]=cron [t2-shop]=shop [t3-bus]=bus [t4-resolve]=resolve [t5-invoice]=invoice [t6-ui]=relay
  [h1-ledger]=ledger [h2-diff]=diff [h3-cache]=cache [h4-table]=table
  [h5-sched]=sched [h6-expr]=expr [h7-queue]=queue [h8-refactor]=refactor)
TMP=$(mktemp -d)
tar -xzf start.tgz -C "$TMP"
[ -f holdout.tgz ] && tar -xzf holdout.tgz -C "$TMP"
[ -f holdout2.tgz ] && tar -xzf holdout2.tgz -C "$TMP"

now() { date +%s; }
log() { echo "$(date -u +%FT%TZ) $*"; }

make_dir() {
  local task=$1 dir
  if [ -z "${SHORT[$task]:-}" ]; then
    log "unknown task: $task"; return 1
  fi
  if [ ! -d "$TMP/$task/start" ]; then
    log "task not found in tarballs: $task"; return 1
  fi
  dir="${SHORT[$task]}-$ROUND-$(head -c 3 /dev/urandom | od -An -tx1 | tr -d ' \n')"
  cp -r "$TMP/$task/start" "$KATAS/$dir"
  (cd "$KATAS/$dir" && git init -q && git add -A && git -c user.name=dev -c user.email=dev@localhost commit -qm "Initial state")
  echo "$dir"
}

busy_agents() {
  paseo ls --home "$BENCH_HOME" -g -a --json 2>/dev/null | node -e '
    const dir = process.argv[1], home = process.env.HOME;
    let s = ""; process.stdin.on("data", d => s += d).on("end", () => {
      let list = []; try { list = JSON.parse(s); } catch {}
      const mine = list.filter(a => { const c = String(a.cwd || "").replace(/^~/, home); return c === dir || c.startsWith(dir + "/"); });
      const busy = mine.filter(a => !["idle", "error", "closed"].includes(a.status) && !a.archived);
      console.log(busy.length + " " + mine.length + " " + mine.map(a => a.shortId + ":" + a.provider + ":" + a.status).join(","));
    });' "$KATAS/$1"
}

run_b() {
  local dir=$1 task=$2 t0 last out
  t0=$(now)
  log "start b $task ($dir) provider=opencode model=$MODEL thinking=max mode=build"
  paseo run --home "$BENCH_HOME" --provider opencode --model "$MODEL" --thinking max --mode build \
    --cwd "$KATAS/$dir" --title "kata $dir" --json --wait-timeout "${LIMIT_S}s" "$PROMPT" > "$OUT/$task.json" 2> "$OUT/$task.err"
  echo $? > "$OUT/$task.exit"
  log "$task: first turn ended after $(($(now) - t0)) s"
  last=$(now)
  while :; do
    out=$(busy_agents "$dir")
    if [ "${out%% *}" != "0" ]; then last=$(now); fi
    echo "$(date -u +%T) $out" >> "$OUT/$task.watch"
    if [ $(($(now) - last)) -ge $SETTLE_S ]; then break; fi
    if [ $(($(now) - t0)) -ge $((LIMIT_S + 900)) ]; then log "$task: hit the time limit"; break; fi
    sleep 20
  done
  echo "$t0 $last" > "$OUT/$task.time"
  log "end $task after $((last - t0)) s"
}

run_a() {
  local dir=$1 task=$2 t0 t1
  t0=$(now)
  log "start a $task ($dir) model=$MODEL_REF auto-approve single-agent"
  # Keep the plain arm genuinely single-agent: the global OpenCode config defines go-scout/go-builder
  # subagents and a task tool, so disable the task tool for this run only.
  (cd "$KATAS/$dir" && env -u PASEO_HOME \
    OPENCODE_CONFIG_CONTENT='{"agent":{"build":{"tools":{"task":false},"permission":{"task":"deny"}}}}' \
    timeout "${LIMIT_S}s" opencode run --agent build -m "$MODEL_REF" --format json --auto \
      --title "kata $dir" "$PROMPT" < /dev/null) > "$OUT/$task.json" 2> "$OUT/$task.err"
  echo $? > "$OUT/$task.exit"
  t1=$(now)
  echo "$t0 $t1" > "$OUT/$task.time"
  log "end $task after $((t1 - t0)) s"
}

if [ "$ARM" = b ]; then
  ./bench-daemon.sh start >/dev/null || { log "bench daemon unavailable"; exit 1; }
  paseo provider models opencode --home "$BENCH_HOME" --json > "$OUT/provider-opencode.json" 2>/dev/null || true
fi

log "round $ROUND (arm $ARM): $*"
for task in "$@"; do
  while [ "$(jobs -rp | wc -l)" -ge "$PAR" ]; do sleep 5; done
  dir=$(make_dir "$task") || continue
  printf '%s\t%s\n' "$task" "$dir" >> "$OUT/map.tsv"
  if [ "$ARM" = a ]; then run_a "$dir" "$task" & else run_b "$dir" "$task" & fi
  sleep 2
done
wait
rm -rf "$TMP"
log "round $ROUND done"
touch "$OUT/DONE"
