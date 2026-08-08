#!/usr/bin/env bash
# Deno Deploy-তে এক কমান্ডে ডিপ্লয়।
#
#   export DENO_DEPLOY_TOKEN=ddo_xxx       # console.deno.com → Account → Access Tokens
#   ./scripts/deploy.sh
#
# ~/.codex/auth.json থেকে refresh token নিজে নিয়ে নেয়, PROXY_KEY না থাকলে
# একটা বানিয়ে .env-এ রেখে দেয়, তারপর দুটোই Deno Deploy-র env var হিসেবে পাঠায়।
#
# দ্রষ্টব্য: এটা `deno deploy` (deno 2.x-এর বিল্ট-ইন সাবকমান্ড, console.deno.com)
# ব্যবহার করে — পুরোনো `deployctl` নয়। `ddo_` টোকেন deployctl-এ কাজ করে না।

set -euo pipefail

ORG="${DENO_ORG:-}"
APP="${DENO_APP:-codex-oauth-proxy}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

command -v deno >/dev/null || {
	echo "deno পাওয়া যায়নি। ইনস্টল করো:  curl -fsSL https://deno.land/install.sh | sh" >&2
	exit 1
}

if [ -z "${DENO_DEPLOY_TOKEN:-}" ]; then
	echo "DENO_DEPLOY_TOKEN সেট করা নেই।" >&2
	echo "  https://console.deno.com → Account → Access Tokens থেকে বানিয়ে:" >&2
	echo "  export DENO_DEPLOY_TOKEN=ddo_xxxxx" >&2
	exit 1
fi

if [ -z "$ORG" ]; then
	ORG="$(deno deploy whoami --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["orgs"][0]["slug"])')"
	echo "org: $ORG  (DENO_ORG দিয়ে বদলানো যায়)"
fi

# --- refresh token ---
AUTH_FILE="${CODEX_HOME:-$HOME/.codex}/auth.json"
if [ -n "${OPENAI_REFRESH_TOKEN:-}" ]; then
	REFRESH="$OPENAI_REFRESH_TOKEN"
elif [ -f "$AUTH_FILE" ]; then
	REFRESH="$(deno run --allow-read --allow-env scripts/get-refresh-token.ts --raw)"
else
	echo "refresh token পাওয়া যায়নি। আগে চালাও:  npx openai-oauth@latest login" >&2
	exit 1
fi

# --- proxy key ---
if [ -n "${PROXY_KEY:-}" ]; then
	KEY="$PROXY_KEY"
elif [ -f .env ] && grep -q '^PROXY_KEY=.\+' .env; then
	KEY="$(grep '^PROXY_KEY=' .env | head -1 | cut -d= -f2-)"
else
	KEY="sk-proxy-$(openssl rand -hex 24)"
	printf '\nPROXY_KEY=%s\n' "$KEY" >> .env
	echo "নতুন PROXY_KEY বানিয়ে .env-এ যোগ করা হয়েছে।"
fi

# secrets প্রজেক্টের বাইরে একটা temp ফাইলে
ENVF="$(mktemp)"
trap 'rm -f "$ENVF"' EXIT
umask 077
printf 'OPENAI_REFRESH_TOKEN=%s\nPROXY_KEY=%s\n' "$REFRESH" "$KEY" > "$ENVF"

# অ্যাপ না থাকলে বানাও।
#
# ⚠️ গুরুত্বপূর্ণ: আপলোডার entrypoint-এর module graph ধরে ফাইল পাঠায়। তাই
# প্রথম create-এই আসল entrypoint দিতে হবে — ভুল entrypoint দিয়ে অ্যাপ বানালে
# বাকি ফাইল কখনো আপলোড হয় না এবং পরের deploy গুলো
# "Entrypoint ... not found" দিয়ে fail করতে থাকে। সেক্ষেত্রে নতুন অ্যাপ বানানো
# ছাড়া উপায় নেই (CLI-তে app delete নেই, ড্যাশবোর্ড থেকে মুছতে হয়)।
if ! deno deploy apps get --org="$ORG" --app="$APP" >/dev/null 2>&1; then
	echo "অ্যাপ বানানো হচ্ছে: $APP"
	deno deploy create --non-interactive \
		--org="$ORG" --app="$APP" \
		--source=local --runtime-mode=dynamic \
		--entrypoint=src/main.ts --region=global \
		--do-not-use-detected-build-config --ignore='.env'
fi

deno deploy env load "$ENVF" --non-interactive --replace --org="$ORG" --app="$APP"

deno deploy --non-interactive --prod \
	--org="$ORG" --app="$APP" \
	--entrypoint=src/main.ts --ignore='.env'

echo ""
echo "ব্যবহার করো:"
echo "  OPENAI_BASE_URL=https://$APP.$ORG.deno.net/v1"
echo "  OPENAI_API_KEY=$KEY      (এটা .env-এও আছে)"
echo ""
echo "যাচাই:  curl -s https://$APP.$ORG.deno.net/health"
