# codex-oauth-proxy

ChatGPT অ্যাকাউন্টের OAuth টোকেন দিয়ে একটা **OpenAI-compatible API**, Deno Deploy-তে
হোস্ট করার জন্য। [openai-oauth](https://github.com/EvanZhouDev/openai-oauth) এর
`@openai-oauth/core` + `@openai-oauth/ai-sdk` এর উপর Hono দিয়ে বানানো।

```
ক্লায়েন্ট → এই প্রক্সি → chatgpt.com/backend-api/codex
```

## Endpoints

| Route | কাজ |
|---|---|
| `GET /health` | টোকেন ঠিক আছে কিনা + account id |
| `GET /v1/models` | অ্যাকাউন্ট অনুযায়ী মডেল লিস্ট |
| `POST /v1/responses` | Responses API (stateless passthrough) |
| `POST /v1/chat/completions` | Chat Completions (stream + tool call সহ) |
| `POST /v1/images/generations` | ইমেজ জেনারেশন |
| `POST /v1/images/edits` | ইমেজ এডিট (multipart) |

`/v1/*` সবকিছুতে `Authorization: Bearer $PROXY_KEY` লাগে।

---

## ১. টোকেন নাও

আগে লোকাল মেশিনে ChatGPT দিয়ে লগইন করো:

```bash
npx openai-oauth@latest login
```

তারপর refresh token বের করো:

```bash
deno task token
```

## ২. লোকালে চালাও

```bash
cp .env.example .env
```

`.env`-এ `OPENAI_REFRESH_TOKEN` আর `PROXY_KEY` বসিয়ে:

```bash
deno task dev
```

যাচাই করো:

```bash
curl -s localhost:8000/health
```

```bash
curl -s localhost:8000/v1/chat/completions -H "Authorization: Bearer $PROXY_KEY" -H "Content-Type: application/json" -d '{"model":"gpt-5.4-mini","messages":[{"role":"user","content":"hi"}],"stream":true}'
```

## ৩. Deno Deploy-তে ডিপ্লয়

> **`deployctl` ব্যবহার করবে না।** ওটা পুরোনো Deploy Classic (`dash.deno.com`)।
> বর্তমান প্ল্যাটফর্মের টোকেন `ddo_` দিয়ে শুরু হয় এবং `deno deploy`
> (deno 2.x-এর বিল্ট-ইন সাবকমান্ড, `console.deno.com`) লাগে।

### GitHub দিয়ে — সুপারিশকৃত

লোকাল আপলোডারে একটা ফাঁদ আছে (নিচে দেখো), তাই git থেকে টানাই নির্ভরযোগ্য:

1. রেপোতে push করো (`.env` যাবে না — `.gitignore`-এ আছে)
2. [console.deno.com](https://console.deno.com) → New App → GitHub রেপো সিলেক্ট
3. Entrypoint: `src/main.ts`
4. Environment Variables-এ `OPENAI_REFRESH_TOKEN` আর `PROXY_KEY` যোগ করো

### লোকাল থেকে

```bash
export DENO_DEPLOY_TOKEN=ddo_xxxxx
```

```bash
./scripts/deploy.sh
```

⚠️ **আপলোডার entrypoint-এর module graph ধরে ফাইল পাঠায়।** প্রথম `create`-এই
সঠিক entrypoint (`src/main.ts`) না দিলে বাকি ফাইল কখনো আপলোড হয় না, আর পরের
প্রতিটা deploy `Entrypoint at '...' not found` দিয়ে fail করে। ভুল হয়ে গেলে
নতুন নামে অ্যাপ বানাতে হবে — CLI-তে app delete নেই, ড্যাশবোর্ড থেকে মুছতে হয়।

## ৪. ব্যবহার

```bash
export OPENAI_BASE_URL="https://<project>.deno.dev/v1"
export OPENAI_API_KEY="<PROXY_KEY>"
```

যেকোনো OpenAI-compatible ক্লায়েন্টে (Cursor, Cline, LibreChat, openai SDK) এই
দুটো বসিয়ে দিলেই চলবে।

---

## যা মনে রাখতে হবে

- **`/v1/responses` stateless** — `previous_response_id` বা `item_reference`
  সাপোর্ট করে না, প্রতিবার পুরো history `input`-এ পাঠাতে হবে। (Deploy-এ isolate
  ক্ষণস্থায়ী, তাই `responsesState: false` রাখা হয়েছে।)
- **স্ট্রিমিং ব্যবহার করো** (`"stream": true`)। non-stream মোডে পুরো SSE স্ট্রিম
  সার্ভারে parse হয়ে JSON-এ জোড়া লাগে — অনেক বেশি CPU খায়।
- **`PROXY_KEY` ছাড়া প্রক্সি বন্ধ থাকে** (503)। পাবলিক URL-এ key ছাড়া রাখলে যে কেউ
  তোমার ChatGPT অ্যাকাউন্ট খরচ করবে।
- **Deno KV এই প্ল্যাটফর্মে নেই** — লাইভে যাচাই করা হয়েছে, `Deno.openKv is not a
  function`। তাই `src/credentials.ts`-এর in-memory fallback পাথটাই আসলে চলে:
  প্রতি cold start-এ একবার রিফ্রেশ হয়, আর OpenAI যদি refresh token rotate করে
  তবে নতুনটা persist হবে না (তখন env var-এর টোকেন হাতে আপডেট করতে হবে)।
  KV ফিরে এলে atomic-check কোডপথটা এমনিতেই সক্রিয় হয়ে যাবে।
- **`refresh_token` পাসওয়ার্ডের সমান।** commit করো না, শেয়ার করো না।

## লাইসেন্স ও দায়

আপস্ট্রিম প্রজেক্টটি Apache-2.0, কিন্তু অনানুষ্ঠানিক — OpenAI-র সাথে সম্পর্কিত নয়।
নিজের অ্যাকাউন্টের টোকেন নিজে ব্যবহার করাই উদ্দিষ্ট; একটা অ্যাকাউন্ট দিয়ে অনেক
ইউজারকে সার্ভ করা আপস্ট্রিমের নিজের গাইডলাইন এবং OpenAI-র Terms of Use — দুটোরই
পরিপন্থী। OpenAI যেকোনো সময় এই এন্ডপয়েন্ট বদলে দিতে পারে।
