import { Hono } from "hono"
import { cors } from "hono/cors"
import { createOpenAIOAuth } from "@openai-oauth/ai-sdk"
import { createOpenAIOAuthTransport } from "@openai-oauth/core"
import { handleChatCompletions } from "./chat-completions.ts"
import { getSession, probeSession } from "./credentials.ts"
import {
	copyUpstreamResponse,
	isRecord,
	toErrorResponse,
	toJsonResponse,
	usesServerReplayState,
} from "./shared.ts"

const transport = createOpenAIOAuthTransport({
	auth: getSession,
	baseURL: Deno.env.get("CODEX_BASE_URL") || undefined,
	// Worker/Deploy-এ isolate ক্ষণস্থায়ী, তাই ক্লায়েন্ট-সাইড replay cache
	// রাখার মানে নেই — CLI-ও ঠিক এটাই করে।
	responsesState: false,
})

const provider = createOpenAIOAuth(transport)

const modelAllowlist = (Deno.env.get("MODELS") ?? "")
	.split(",")
	.map((value) => value.trim())
	.filter((value) => value.length > 0)

const proxyKey = Deno.env.get("PROXY_KEY")

const app = new Hono()

app.use(
	"/v1/*",
	cors({
		origin: Deno.env.get("CORS_ORIGIN") ?? "*",
		allowHeaders: ["authorization", "content-type"],
		allowMethods: ["GET", "POST", "OPTIONS"],
	}),
)

/**
 * এই endpoint পাবলিক ইন্টারনেটে থাকবে। PROXY_KEY সেট না থাকলে যে কেউ
 * তোমার ChatGPT অ্যাকাউন্ট খরচ করতে পারবে — তাই সেট না থাকলে বন্ধ রাখি।
 */
app.use("/v1/*", async (c, next) => {
	if (!proxyKey) {
		return toErrorResponse(
			"PROXY_KEY সেট করা নেই — নিরাপত্তার জন্য প্রক্সি বন্ধ রাখা হয়েছে।",
			503,
			"configuration_error",
		)
	}

	const presented = c.req.header("authorization")?.replace(/^Bearer\s+/i, "") ??
		c.req.header("x-api-key")

	if (presented !== proxyKey) {
		return toErrorResponse("Invalid API key.", 401, "authentication_error")
	}

	await next()
})

app.get("/health", async () => {
	const probe = await probeSession()
	return toJsonResponse(
		probe.ok
			? { ok: true, replay_state: "stateless", account_id: probe.accountId }
			: { ok: false, error: probe.message },
		probe.ok ? 200 : 503,
	)
})

app.get("/v1/models", async () => {
	if (modelAllowlist.length > 0) {
		return toJsonResponse({
			object: "list",
			data: modelAllowlist.map((id) => ({
				id,
				object: "model",
				created: 0,
				owned_by: "codex-oauth",
			})),
		})
	}

	return copyUpstreamResponse(await transport.request("/models"))
})

app.post("/v1/responses", async (c) => {
	const body = await c.req.json().catch(() => undefined)
	if (!isRecord(body)) {
		return toErrorResponse("Request body must be a JSON object.")
	}

	if (usesServerReplayState(body)) {
		return toErrorResponse(
			"এই প্রক্সি stateless। `previous_response_id` বা `item_reference` সাপোর্ট করে না — প্রতিবার পুরো conversation history `input`-এ পাঠাও।",
		)
	}

	const upstream = await transport.request("/responses", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify(body),
		signal: c.req.raw.signal,
	})

	return copyUpstreamResponse(upstream)
})

app.post("/v1/chat/completions", (c) =>
	handleChatCompletions(c.req.raw, provider))

app.post("/v1/images/generations", async (c) => {
	const upstream = await transport.request("/images/generations", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: await c.req.text(),
		signal: c.req.raw.signal,
	})

	return copyUpstreamResponse(upstream)
})

app.post("/v1/images/edits", async (c) => {
	// core-এর prepareCodexImageRequest FormData-কে base64 data URL সহ
	// JSON বডিতে রূপান্তর করে, তাই এখানে FormData-ই পাঠাতে হবে।
	const upstream = await transport.request("/images/edits", {
		method: "POST",
		body: await c.req.formData(),
		signal: c.req.raw.signal,
	})

	return copyUpstreamResponse(upstream)
})

app.onError((error) => {
	console.error(error)
	const message = error instanceof Error
		? error.message
		: "Unexpected server error."

	// ক্রেডেনশিয়াল না থাকা মানে সার্ভার ভুল কনফিগার করা — 500 নয়, 503।
	const isCredentialProblem = /OPENAI_REFRESH_TOKEN|account id|refresh token/i
		.test(message)

	return isCredentialProblem
		? toErrorResponse(message, 503, "configuration_error")
		: toErrorResponse(message, 500, "server_error")
})

app.notFound(() => toErrorResponse("Route not found.", 404, "not_found_error"))

export { app }

// Deno Deploy নিজেই পোর্ট ঠিক করে দেয়; লোকালে PORT দিয়ে বদলানো যায়।
Deno.serve({ port: Number(Deno.env.get("PORT") ?? 8000) }, app.fetch)

// build: 20260808T233309Z

// redeploy 235917
