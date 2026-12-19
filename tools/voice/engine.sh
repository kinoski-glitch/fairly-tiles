#!/bin/sh
# 開発用のクラウド環境(Linux)で VOICEVOX のエンジンを動かす。
# 公式の Docker イメージ(CPU 版)を、版と中身の指紋(ダイジェスト)で固定して使う。
# 起動したら http://127.0.0.1:50021 で待ち受けるので、そのまま tools/voice/gen_voice.py を動かせる。
#
#   sh tools/voice/engine.sh         起動(初回はイメージを約2GB取ってくる)
#   sh tools/voice/engine.sh stop    止める
#
# エンジンの版を上げるときは、IMAGE を書き換えて docs/design.md「音」の版も直す。
set -eu
IMAGE='voicevox/voicevox_engine:cpu-0.26.1@sha256:46fe4ddaef27e8bfc2ff4f9709d27f3e38e295d405c5f9351d7c62056e0b4ca7'
NAME=voicevox
URL=http://127.0.0.1:50021

if [ "${1:-}" = stop ]; then
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  echo 'VOICEVOX のエンジンを止めました'
  exit 0
fi

if curl -s -m 2 "$URL/version" >/dev/null 2>&1; then
  echo "VOICEVOX のエンジンはもう動いています(版 $(curl -s "$URL/version"))"
  exit 0
fi

# Docker が動いていなければ起動する(クラウド環境では最初は止まっている)
if ! docker info >/dev/null 2>&1; then
  echo 'Docker を起動します'
  (dockerd >"${TMPDIR:-/tmp}/dockerd.log" 2>&1 &)
  i=0
  until docker info >/dev/null 2>&1; do
    i=$((i + 1)); [ "$i" -gt 60 ] && { echo 'Docker が起動しませんでした'; exit 1; }
    sleep 1
  done
fi

docker rm -f "$NAME" >/dev/null 2>&1 || true
# 外からはつながらないよう、この機械の中(127.0.0.1)だけで待ち受ける
docker run -d --rm --name "$NAME" -p 127.0.0.1:50021:50021 "$IMAGE" >/dev/null
i=0
until curl -s -m 2 "$URL/version" >/dev/null 2>&1; do
  i=$((i + 1)); [ "$i" -gt 120 ] && { echo 'エンジンが起動しませんでした'; docker logs "$NAME" | tail -20; exit 1; }
  sleep 1
done
echo "VOICEVOX のエンジンを起動しました(版 $(curl -s "$URL/version")、$URL)"
