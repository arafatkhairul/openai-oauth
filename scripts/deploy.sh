#!/usr/bin/env bash
# Deno Deploy-তে এক কমান্ডে ডিপ্লয়।
#
#   export DENO_DEPLOY_TOKEN=ddp_xxx        # dash.deno.com/account#access-tokens
#   ./scripts/deploy.sh
#
# ~/.codex/auth.json থেকে refresh token নিজে নিয়ে নেয়, PROXY_KEY না থাকলে
# একটা বানিয়ে .env-এ রেখে দেয়, তারপর দুটোই Deno Deploy-র env var হিসেবে পাঠায়।

set -euo pipefail

PROJECT="${DENO_PROJECT:-codex-oauth-proxy}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

# deno/deployctl খুঁজে নাও — গ্লোবাল না থাকলে প্রজেক্টের ভেতরেরটা ব্যবহার করো।
export PATH="$HOME/.deno/bin:$ROOT/.deno/bin:$PATH"

command -v deno >/dev/null || {
	echo "deno পাওয়া যায়নি। ইনস্টল করো:  curl -fsSL https://deno.land/install.sh | sh" >&2
	exit 1
}
command -v deployctl >/dev/null || {
	echo "deployctl পাওয়া যায়নি। ইনস্টল করো:  deno install -gArf jsr:@deno/deployctl" >&2
	exit 1
}

if [ -z "${DENO_DEPLOY_TOKEN:-}" ]; then
	echo "DENO_DEPLOY_TOKEN সেট করা নেই।" >&2
	echo "  https://dash.deno.com/account#access-tokens থেকে একটা টোকেন বানিয়ে:" >&2
	echo "  export DENO_DEPLOY_TOKEN=ddp_xxxxx" >&2
	exit 1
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

echo "ডিপ্লয় হচ্ছে → project: $PROJECT"

deployctl deploy \
	--project="$PROJECT" \
	--entrypoint=src/main.ts \
	--env="OPENAI_REFRESH_TOKEN=$REFRESH" \
	--env="PROXY_KEY=$KEY" \
	--prod

echo ""
echo "হয়ে গেছে। ব্যবহার করো:"
echo "  OPENAI_BASE_URL=https://$PROJECT.deno.dev/v1"
echo "  OPENAI_API_KEY=$KEY      (এটা .env-এও আছে)"
echo ""
echo "যাচাই:  curl -s https://$PROJECT.deno.dev/health"
