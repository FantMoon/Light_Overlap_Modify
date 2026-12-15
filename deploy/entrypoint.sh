#!/bin/sh
# Fly 볼륨은 root 소유로 붙는다. root로 시작해 DATA_DIR(=/data) 소유권을 node에게 맞추고, node 사용자로 내려가 서버를 실행한다.
# exec로 바꿔 서버가 PID 1의 자식이 아니라 이 프로세스 자리를 이어받는다 → Fly의 SIGTERM이 node에 바로 닿는다.
set -e
DIR="${DATA_DIR:-/data}"
mkdir -p "$DIR"
# 이미 node 소유면 건너뜀 (파일이 많을 때 시작이 느려지지 않게)
if [ "$(stat -c %U "$DIR")" != "node" ]; then chown -R node:node "$DIR"; fi
if [ -n "$BACKUP_DIR" ]; then mkdir -p "$BACKUP_DIR"; chown node:node "$BACKUP_DIR"; fi
if [ "$(id -u)" = "0" ]; then
  exec setpriv --reuid=node --regid=node --init-groups -- "$@"
fi
exec "$@"
