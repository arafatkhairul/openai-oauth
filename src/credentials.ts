import {
	deriveAccountId,
	type OpenAIOAuthSession,
	parseJwtClaims,
	refreshOpenAIOAuthTokens,
} from "@openai-oauth/core"

const KV_KEY = ["openai-oauth", "session"] as const

/** Access token মেয়াদ শেষের এত আগেই রিফ্রেশ করে ফেলি। */
const REFRESH_MARGIN_MS = 5 * 60 * 1000

/** JWT-তে `exp` না থাকলে এই ব্যবধানে রিফ্রেশ (Codex-এর টোকেন ~১ ঘণ্টা টেকে)। */
const REFRESH_INTERVAL_MS = 55 * 60 * 1000

let kvHandle: Deno.Kv | null | undefined
let memorySession: OpenAIOAuthSession | undefined
let inflight: Promise<OpenAIOAuthSession> | undefined

/**
 * Deno KV না থাকলে (লোকালে `--unstable-kv` ছাড়া চালালে, বা প্ল্যাটফর্মে
 * KV disabled থাকলে) in-memory fallback-এ নেমে যায়। তখন প্রতিটা নতুন
 * isolate একবার করে রিফ্রেশ করবে — কাজ চলবে, শুধু rotation persist হবে না।
 */
const getKv = async (): Promise<Deno.Kv | null> => {
	if (kvHandle !== undefined) {
		return kvHandle
	}

	try {
		kvHandle = await Deno.openKv()
	} catch {
		console.warn("Deno KV পাওয়া যায়নি — in-memory session cache ব্যবহার হচ্ছে।")
		kvHandle = null
	}

	return kvHandle
}

const parseIsoDate = (value: string | undefined): Date | undefined => {
	if (typeof value !== "string" || value.length === 0) {
		return undefined
	}
	const date = new Date(value)
	return Number.isNaN(date.getTime()) ? undefined : date
}

const isFresh = (session: OpenAIOAuthSession): boolean => {
	if (typeof session.accessToken !== "string" || !session.accessToken) {
		return false
	}

	const claims = parseJwtClaims(session.accessToken)
	const exp = claims && typeof claims.exp === "number" ? claims.exp : undefined
	if (typeof exp === "number") {
		return exp * 1000 > Date.now() + REFRESH_MARGIN_MS
	}

	const lastRefresh = parseIsoDate(session.lastRefresh)
	return lastRefresh
		? lastRefresh.getTime() > Date.now() - REFRESH_INTERVAL_MS
		: false
}

const requireRefreshToken = (): string => {
	const token = Deno.env.get("OPENAI_REFRESH_TOKEN")
	if (!token) {
		throw new Error(
			"OPENAI_REFRESH_TOKEN সেট করা নেই। `deno task token` চালিয়ে টোকেন নিয়ে env-এ বসাও।",
		)
	}
	return token
}

const refreshFrom = async (
	refreshToken: string,
	previous: OpenAIOAuthSession | undefined,
): Promise<OpenAIOAuthSession> => {
	const token = await refreshOpenAIOAuthTokens({
		refreshToken,
		clientId: Deno.env.get("OPENAI_OAUTH_CLIENT_ID") || undefined,
	})

	const accountId = token.accountId ??
		deriveAccountId(token.idToken) ??
		deriveAccountId(token.accessToken) ??
		previous?.accountId

	if (!accountId) {
		throw new Error(
			"ChatGPT account id পাওয়া যায়নি — refresh token সম্ভবত অচল। আবার login করো।",
		)
	}

	return {
		accessToken: token.accessToken,
		accountId,
		idToken: token.idToken ?? previous?.idToken,
		isFedRamp: token.isFedRamp ?? previous?.isFedRamp,
		// OpenAI rotation করলে নতুনটাই রাখতে হবে, না করলে পুরোনোটা।
		refreshToken: token.refreshToken ?? refreshToken,
		expiresAt: typeof token.expiresIn === "number"
			? new Date(Date.now() + token.expiresIn * 1000).toISOString()
			: undefined,
		lastRefresh: new Date().toISOString(),
	}
}

const loadSession = async (): Promise<OpenAIOAuthSession> => {
	const kv = await getKv()

	if (!kv) {
		if (memorySession && isFresh(memorySession)) {
			return memorySession
		}
		memorySession = await refreshFrom(
			memorySession?.refreshToken ?? requireRefreshToken(),
			memorySession,
		)
		return memorySession
	}

	const entry = await kv.get<OpenAIOAuthSession>(KV_KEY)
	if (entry.value && isFresh(entry.value)) {
		return entry.value
	}

	const refreshed = await refreshFrom(
		entry.value?.refreshToken ?? requireRefreshToken(),
		entry.value ?? undefined,
	)

	// atomic check — এর মাঝে অন্য কোনো isolate লিখে ফেললে আমাদেরটা
	// clobber করব না, তারটাই পড়ে নেব। এতে rotated refresh token হারায় না।
	const commit = await kv.atomic().check(entry).set(KV_KEY, refreshed).commit()
	if (commit.ok) {
		return refreshed
	}

	const latest = await kv.get<OpenAIOAuthSession>(KV_KEY)
	return latest.value && isFresh(latest.value) ? latest.value : refreshed
}

/**
 * একই isolate-এ একসাথে অনেক রিকোয়েস্ট এলে যেন একবারই রিফ্রেশ হয়।
 */
export const getSession = (): Promise<OpenAIOAuthSession> => {
	if (inflight) {
		return inflight
	}

	inflight = loadSession().finally(() => {
		inflight = undefined
	})

	return inflight
}

/** টোকেন ঠিকঠাক আছে কিনা বুট-টাইমে একবার দেখে নেওয়ার জন্য। */
export const probeSession = async (): Promise<
	{ ok: true; accountId: string } | { ok: false; message: string }
> => {
	try {
		const session = await getSession()
		return { ok: true, accountId: session.accountId }
	} catch (error) {
		return {
			ok: false,
			message: error instanceof Error ? error.message : String(error),
		}
	}
}
