#!/bin/sh
# perf-idle.sh PID SECONDS — sample the server's CPU share while the desktop is
# untouched, so an idle tick can be shown to cost nothing.

set -eu

pid=$1
secs=$2

jiffies() { awk '{print $14 + $15}' "/proc/$pid/stat"; }

before=$(jiffies)
start=$(date +%s%N)
sleep "$secs"
end=$(date +%s%N)
after=$(jiffies)
hz=$(getconf CLK_TCK)

echo "$before $after $start $end $hz" | awk '{
  elapsed = ($4 - $3) / 1e9
  cpu = ($2 - $1) / $5
  printf "IDLE seconds=%.2f cpu_s=%.3f cpu_pct=%.2f\n", elapsed, cpu, 100 * cpu / elapsed
}'
