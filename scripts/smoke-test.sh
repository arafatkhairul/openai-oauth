#!/usr/bin/env bash
# লাইভ প্রক্সির সব endpoint একবারে যাচাই করে।
#
#   ./scripts/smoke-test.sh
#   ./scripts/smoke-test.sh https://অন্য-কোনো-url    # ভিন্ন হোস্ট হলে
#
# PROXY_KEY .env থেকে নেয়, তাই টার্মিনালে key দেখাতে হয় না।

set -uo pipefail

BASE="${1:-${OPENAI_BASE_URL:-https://openai.arafatkhairul.deno.net}}"
BASE="${BASE%/}"; BASE="${BASE%/v1}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

KEY="${PROXY_KEY:-$(grep '^PROXY_KEY=' "$ROOT/.env" 2>/dev/null | head -1 | cut -d= -f2-)}"
if [ -z "$KEY" ]; then
	echo "PROXY_KEY পাওয়া যায়নি — .env-এ রাখো বা env var হিসেবে দাও।" >&2
	exit 1
fi

MODEL="${MODEL:-gpt-5.4-mini}"
pass=0; fail=0
ok()   { printf '  \033[32m✔\033[0m %s\n' "$1"; pass=$((pass+1)); }
bad()  { printf '  \033[31m✘\033[0m %s\n' "$1"; fail=$((fail+1)); }
head_() { printf '\n\033[1m%s\033[0m\n' "$1"; }

head_ "1. /health"
BODY=$(curl -s -m 30 "$BASE/health")
echo "$BODY" | grep -q '"ok":true' && ok "$BODY" || bad "$BODY"

head_ "2. auth gate (কী ছাড়া 401 হওয়ার কথা)"
CODE=$(curl -s -m 30 -o /dev/null -w '%{http_code}' "$BASE/v1/models")
[ "$CODE" = "401" ] && ok "HTTP $CODE" || bad "HTTP $CODE (401 প্রত্যাশিত ছিল)"

head_ "3. /v1/models"
CODE=$(curl -s -m 60 -o /tmp/st_models.json -w '%{http_code}' -H "Authorization: Bearer $KEY" "$BASE/v1/models")
if [ "$CODE" = "200" ]; then
	ok "$(python3 -c "import json;print(', '.join(m['id'] for m in json.load(open('/tmp/st_models.json'))['data']))" 2>/dev/null)"
else
	bad "HTTP $CODE"
fi

head_ "4. chat completion (non-stream)"
CODE=$(curl -s -m 120 -o /tmp/st_chat.json -w '%{http_code}' \
	-H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
	-d "{\"model\":\"$MODEL\",\"messages\":[{\"role\":\"user\",\"content\":\"Reply with exactly: pong\"}]}" \
	"$BASE/v1/chat/completions")
if [ "$CODE" = "200" ]; then
	ok "$(python3 -c "
import json; d=json.load(open('/tmp/st_chat.json')); c=d['choices'][0]
print(repr(c['message']['content']), '| finish:', c['finish_reason'], '| tokens:', d['usage']['total_tokens'])" 2>/dev/null)"
else
	bad "HTTP $CODE — $(head -c 160 /tmp/st_chat.json)"
fi

head_ "5. chat completion (streaming)"
curl -sN -m 120 -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
	-d "{\"model\":\"$MODEL\",\"stream\":true,\"messages\":[{\"role\":\"user\",\"content\":\"Count 1 to 5, comma separated, nothing else.\"}]}" \
	"$BASE/v1/chat/completions" > /tmp/st_stream.txt 2>&1
CHUNKS=$(grep -c '^data:' /tmp/st_stream.txt)
TEXT=$(python3 -c "
import json
t=''
for line in open('/tmp/st_stream.txt'):
    if not line.startswith('data: '): continue
    p=line[6:].strip()
    if p=='[DONE]': break
    try: d=json.loads(p)
    except: continue
    for ch in d.get('choices',[]): t += (ch.get('delta') or {}).get('content') or ''
print(t)" 2>/dev/null)
if [ "$CHUNKS" -gt 1 ] && [ -n "$TEXT" ]; then
	ok "$CHUNKS চাংক → $(printf '%q' "$TEXT")"
else
	bad "চাংক=$CHUNKS  টেক্সট=$(printf '%q' "$TEXT")"
fi

head_ "6. /v1/responses"
CODE=$(curl -s -m 120 -o /tmp/st_resp.json -w '%{http_code}' \
	-H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
	-d "{\"model\":\"$MODEL\",\"input\":\"Say OK\"}" "$BASE/v1/responses")
if [ "$CODE" = "200" ]; then
	ok "$(python3 -c "
import json; d=json.load(open('/tmp/st_resp.json'))
print(d.get('status'), '|', repr(''.join(c.get('text','') for i in d.get('output',[]) for c in (i.get('content') or []) if c.get('type')=='output_text')))" 2>/dev/null)"
else
	bad "HTTP $CODE"
fi

head_ "7. stateless গার্ড (400 হওয়ার কথা)"
CODE=$(curl -s -m 30 -o /dev/null -w '%{http_code}' \
	-H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' \
	-d "{\"model\":\"$MODEL\",\"input\":\"x\",\"previous_response_id\":\"resp_1\"}" "$BASE/v1/responses")
[ "$CODE" = "400" ] && ok "HTTP $CODE" || bad "HTTP $CODE (400 প্রত্যাশিত ছিল)"

printf '\n\033[1mফল:\033[0m %d পাস, %d ফেল\n' "$pass" "$fail"
[ "$fail" -eq 0 ] || exit 1
