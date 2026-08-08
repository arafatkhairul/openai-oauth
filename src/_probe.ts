// অস্থায়ী ডায়াগনস্টিক entrypoint — `ai` প্যাকেজ ছাড়া বুট হয় কিনা দেখার জন্য।
import { Hono } from "hono"
import { createOpenAIOAuthTransport } from "@openai-oauth/core"
import { getSession } from "./credentials.ts"

const transport = createOpenAIOAuthTransport({
	auth: getSession,
	responsesState: false,
})

const app = new Hono()

app.get("/health", async () => {
	try {
		const session = await getSession()
		return Response.json({ ok: true, accountId: session.accountId })
	} catch (error) {
		return Response.json(
			{ ok: false, error: error instanceof Error ? error.message : "unknown" },
			{ status: 503 },
		)
	}
})

app.get("/probe/kv", async () => {
	try {
		const kv = await Deno.openKv()
		kv.close()
		return Response.json({ kv: "available" })
	} catch (error) {
		return Response.json({
			kv: "unavailable",
			error: error instanceof Error ? error.message : "unknown",
		})
	}
})

app.get("/probe/models", async () => {
	const upstream = await transport.request("/models")
	return Response.json({
		status: upstream.status,
		body: (await upstream.text()).slice(0, 500),
	})
})

Deno.serve({ port: Number(Deno.env.get("PORT") ?? 8000) }, app.fetch)
