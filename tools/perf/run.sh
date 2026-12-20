#!/usr/bin/env bash
# قياس الأداء (docs/PERF_AUDIT.md) على المحاكي فقط، ببيانات وهمية بحجم الإنتاج.
# الاستعمال: npm run perf  ← النتيجة في perf-results/result.json (خارج git)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
# PERF_DIST: مجلد بناء جاهز للمقارنة (مثلاً نسخة قبل التغيير)؛ وإلا يُبنى المستودع الحالي
OUT="${PERF_DIST:-$ROOT/dist-perf}"
RES="$ROOT/perf-results"
mkdir -p "$RES"

if [[ "${1:-}" != "--inside" ]]; then
  if [[ -z "${PERF_DIST:-}" ]]; then
  # بناء الإنتاج موجّهاً إلى المحاكي. سياسة CSP تُزال من هذه النسخة المحلية فقط
  # (لا تسمح بـ 127.0.0.1)، ولا تُنشر أبداً: dist-perf خارج git وخارج سير النشر.
  (cd "$ROOT" && VITE_USE_EMULATORS=true VITE_FIREBASE_PROJECT_ID=demo-raseed npx vite build --outDir "$OUT" --emptyOutDir)
  sed -i 's#<meta http-equiv="Content-Security-Policy"[^>]*>##' "$OUT/index.html" "$OUT/404.html"
  fi
  cd "$ROOT"
  exec npx firebase emulators:exec --only auth,firestore --project demo-raseed "bash tools/perf/run.sh --inside"
fi

node "$ROOT/tools/perf/seed.mjs"
node "$ROOT/tools/perf/serve.mjs" "$OUT" 4180 &
SERVER=$!
trap 'kill $SERVER 2>/dev/null || true' EXIT
sleep 1
node "$ROOT/tools/perf/measure.mjs" > "$RES/result.json" 2> "$RES/runs.log"
cat "$RES/result.json"
