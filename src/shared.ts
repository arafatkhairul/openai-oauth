import type { JsonValue, UsageLike } from "./types.ts"

const jsonHeaders = {
	"content-type": "application/json; charset=utf-8",
}

export const sseHeaders = {
	"content-type": "text/event-stream; charset=utf-8",
	"cache-control": "no-cache, no-transform",
	connection: "keep-alive",
	"x-accel-buffering": "no",
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value)

export const isJsonValue = (value: unknown): value is JsonValue => {
	if (
		value == null ||
		typeof value === "string" ||
		typeof value === "number" ||
		typeof value === "boolean"
	) {
		return true
	}

	if (Array.isArray(value)) {
		return value.every((item) => isJsonValue(item))
	}

	if (isRecord(value)) {
		return Object.values(value).every((item) => isJsonValue(item))
	}

	return false
}

export const toJsonResponse = (body: unknown, status = 200): Response =>
	new Response(JSON.stringify(body), {
		status,
		headers: { ...jsonHeaders },
	})

export const toErrorResponse = (
	message: string,
	status = 400,
	type = "invalid_request_error",
): Response => toJsonResponse({ error: { message, type } }, status)

export const mapFinishReason = (
	finishReason: string | undefined,
): "stop" | "length" | "tool_calls" | "content_filter" | null => {
	switch (finishReason) {
		case "stop":
			return "stop"
		case "length":
			return "length"
		case "tool-calls":
			return "tool_calls"
		case "content-filter":
			return "content_filter"
		default:
			return null
	}
}

export const toUsage = (usage: UsageLike) => ({
	prompt_tokens: usage.inputTokens ?? 0,
	completion_tokens: usage.outputTokens ?? 0,
	total_tokens: usage.totalTokens ?? 0,
	prompt_tokens_details: usage.cachedInputTokens == null ? undefined : {
		cached_tokens: usage.cachedInputTokens,
	},
	completion_tokens_details: usage.reasoningTokens == null ? undefined : {
		reasoning_tokens: usage.reasoningTokens,
	},
})

/**
 * Upstream response গুলো Deno-র নিজের encoding/length হেডার সহ আসে।
 * সেগুলো রেখে দিলে ক্লায়েন্ট ভুল length পড়ে স্ট্রিম ভেঙে যায়।
 */
export const copyUpstreamResponse = (response: Response): Response => {
	const headers = new Headers(response.headers)
	headers.delete("content-encoding")
	headers.delete("content-length")
	if (!headers.has("content-type")) {
		headers.set("content-type", "application/json; charset=utf-8")
	}

	return new Response(response.body, {
		status: response.status,
		headers,
	})
}

export const usesServerReplayState = (
	body: Record<string, unknown>,
): boolean =>
	typeof body.previous_response_id === "string" ||
	(Array.isArray(body.input) &&
		body.input.some(
			(item) =>
				isRecord(item) &&
				item.type === "item_reference" &&
				typeof item.id === "string",
		))
