#!/bin/sh
# Keep the publisher running on this machine: restart it if it exits, and stop the Mac
# idle-sleeping while it runs. Logs go to publisher/out/publisher.log.
#   publisher/run.sh            start in the background
#   kill $(cat publisher/out/run.pid)   stop it
cd "$(dirname "$0")/.." || exit 1
mkdir -p publisher/out
# One publisher at a time: a second copy would send every update twice.
if [ -f publisher/out/run.pid ] && kill -0 "$(cat publisher/out/run.pid)" 2>/dev/null; then
  echo "publisher already running (supervisor pid $(cat publisher/out/run.pid)); not starting another"
  exit 0
fi
(
  while true; do
    caffeinate -i node --env-file-if-exists=.env publisher/src/publish.ts
    echo "$(date -u +%H:%M:%S) publisher exited ($?); restarting in 10s"
    sleep 10
  done
) >> publisher/out/publisher.log 2>&1 &
echo $! > publisher/out/run.pid
echo "publisher started (supervisor pid $(cat publisher/out/run.pid)); log: publisher/out/publisher.log"
