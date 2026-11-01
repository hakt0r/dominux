#!/bin/sh
# perf-bench.sh PID SECONDS DISPLAY [fps-probe args...] — client-driven animation,
# reported as presented frames plus the server's CPU cost per frame.

set -eu

root=$(cd "$(dirname "$0")/.." && pwd)
jsrex=${JSREX:-jsrex}
pid=$1
secs=$2
display=$3
shift 3
out=/tmp/perf-probe.out

jiffies() { awk '{print $14 + $15}' "/proc/$pid/stat"; }

before=$(jiffies)
start=$(date +%s%N)
"$jsrex" run "$root/scripts/fps-probe.js" --display "$display" --log /dev/null --seconds "$secs" "$@" > "$out" 2>&1
end=$(date +%s%N)
after=$(jiffies)
hz=$(getconf CLK_TCK)
result=$(grep 'FPSPROBE RESULT' "$out" | tail -n 1)

echo "PROBE $result"
echo "$before $after $start $end $hz $result" | awk '{
  before = $1; after = $2; start = $3; end = $4; hz = $5
  sent = 0
  for (i = 6; i <= NF; i++) if ($i ~ /^sent=/) { split($i, pair, "="); sent = pair[2] }
  elapsed = (end - start) / 1e9
  cpu = (after - before) / hz
  printf "BENCH frames=%d seconds=%.2f fps=%.1f cpu_s=%.3f cpu_pct=%.1f ms_per_frame=%.3f\n",
    sent, elapsed, sent / elapsed, cpu, 100 * cpu / elapsed, (sent > 0 ? 1000 * cpu / sent : 0)
}'
