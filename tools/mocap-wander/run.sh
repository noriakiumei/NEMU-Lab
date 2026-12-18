#!/bin/bash
# QuickMagic の FBX（Girl FBX）から、待機の動き wander のデータ（app/src/characters/clips/wander-mocap.json）を作る。
# 使い方（リポジトリのいちばん上で。app/ の npm install と、python の numpy・scipy が要る）：
#   bash tools/mocap-wander/run.sh <入力.fbx>
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
root=$(cd "$here/../.." && pwd)
work=$(mktemp -d)
node "$here/dump.mjs" "$1" "$work/world.json"
python3 "$here/retarget.py" "$work/world.json" "$work/vrm.json"
python3 "$here/process.py" "$work/vrm.json" "$work/joined.json"
python3 "$here/finish.py" "$work/joined.json" "$work/wander.json"
python3 "$here/pack.py" "$work/wander.json" "$root/app/src/characters/clips/wander-mocap.json" 2
rm -rf "$work"
