/**
 * লোকাল Codex auth ফাইল থেকে refresh token বের করে দেখায়।
 *
 *   deno task token          # তথ্য সহ
 *   deno task token --raw    # শুধু টোকেনটা (স্ক্রিপ্টে পাইপ করার জন্য)
 *
 * আগে `npx openai-oauth login` (বা `codex login`) চালিয়ে নিতে হবে।
 */

const raw = Deno.args.includes("--raw")

const candidates = [
	Deno.env.get("CODEX_HOME")
		? `${Deno.env.get("CODEX_HOME")}/auth.json`
		: undefined,
	`${Deno.env.get("HOME") ?? ""}/.codex/auth.json`,
].filter((value): value is string => typeof value === "string" && value !== "")

type AuthFile = {
	tokens?: {
		refresh_token?: string
		account_id?: string
	}
	last_refresh?: string
}

let found: { path: string; data: AuthFile } | undefined

for (const path of candidates) {
	try {
		found = { path, data: JSON.parse(await Deno.readTextFile(path)) }
		break
	} catch (error) {
		if (error instanceof Deno.errors.NotFound) continue
		throw error
	}
}

if (!found) {
	console.error(
		`auth.json পাওয়া যায়নি। যেখানে খুঁজেছি:\n  ${candidates.join("\n  ")}\n\n` +
			"আগে চালাও:  npx openai-oauth login",
	)
	Deno.exit(1)
}

const refreshToken = found.data.tokens?.refresh_token
if (!refreshToken) {
	console.error(`${found.path} ফাইলে refresh_token নেই। আবার login করো।`)
	Deno.exit(1)
}

if (raw) {
	console.log(refreshToken)
} else {
	console.log(`উৎস       : ${found.path}`)
	console.log(`account_id: ${found.data.tokens?.account_id ?? "(নেই)"}`)
	console.log(`শেষ রিফ্রেশ : ${found.data.last_refresh ?? "(নেই)"}`)
	console.log("")
	console.log("OPENAI_REFRESH_TOKEN নিচেরটা:")
	console.log("")
	console.log(refreshToken)
	console.log("")
	console.log("⚠️  এটা পাসওয়ার্ডের সমান। git-এ commit করো না, কাউকে দিও না।")
}
