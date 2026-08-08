// openai-oauth রেপোর chat-completions.ts + chat-stream.ts থেকে পোর্ট করা,
// CLI-র logging লেয়ার বাদ দিয়ে।
import type { OpenAIOAuthProvider } from "@openai-oauth/ai-sdk"
import { generateText, streamText } from "ai"
import { createToolSet, toModelMessages, toToolChoice } from "./chat-messages.ts"
import {
	isRecord,
	mapFinishReason,
	sseHeaders,
	toErrorResponse,
	toJsonResponse,
	toUsage,
} from "./shared.ts"
import type { ChatCompletionResultShape, ChatRequest } from "./types.ts"

const DEFAULT_MODEL = "gpt-5.2"

const isChatRequest = (value: unknown): value is ChatRequest =>
	isRecord(value) &&
	(value.messages === undefined || Array.isArray(value.messages))

const toStopSequences = (stop: ChatRequest["stop"]): string[] | undefined => {
	if (typeof stop === "string") return [stop]
	return Array.isArray(stop) ? stop : undefined
}

const toModelOptions = (request: ChatRequest, provider: OpenAIOAuthProvider) => ({
	model: provider(request.model ?? DEFAULT_MODEL),
	messages: toModelMessages(request.messages ?? []),
	tools: createToolSet(request.tools),
	toolChoice: toToolChoice(request.tool_choice),
	temperature: request.temperature,
	topP: request.top_p,
	stopSequences: toStopSequences(request.stop),
	maxOutputTokens: request.max_tokens,
	providerOptions: {
		openai: {
			parallelToolCalls: request.parallel_tool_calls,
			reasoningEffort: request.reasoning_effort,
		},
	},
})

const encodeSse = (data: unknown): Uint8Array =>
	new TextEncoder().encode(`data: ${JSON.stringify(data)}\n\n`)

const encodeDone = (): Uint8Array => new TextEncoder().encode("data: [DONE]\n\n")

const toChatCompletionResponse = (
	result: ChatCompletionResultShape,
	request: ChatRequest,
): Response => {
	const toolCalls = result.toolCalls.map((toolCall) => ({
		id: toolCall.toolCallId,
		type: "function",
		function: {
			name: toolCall.toolName,
			arguments: JSON.stringify(toolCall.input),
		},
	}))

	return toJsonResponse({
		id: `chatcmpl_${crypto.randomUUID()}`,
		object: "chat.completion",
		created: Math.floor(Date.now() / 1000),
		model: request.model,
		choices: [
			{
				index: 0,
				message: {
					role: "assistant",
					content: result.text.length > 0 ? result.text : null,
					tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
				},
				finish_reason: mapFinishReason(result.finishReason),
			},
		],
		usage: toUsage(result.usage),
	})
}

const streamChatCompletions = (
	request: ChatRequest,
	provider: OpenAIOAuthProvider,
): Response => {
	const toolIndexes = new Map<string, number>()
	const toolsWithDeltas = new Set<string>()
	const created = Math.floor(Date.now() / 1000)
	const id = `chatcmpl_${crypto.randomUUID()}`
	const result = streamText(toModelOptions(request, provider))

	const chunk = (choices: unknown[], usage?: unknown) =>
		encodeSse({
			id,
			object: "chat.completion.chunk",
			created,
			model: request.model,
			choices,
			...(usage === undefined ? {} : { usage }),
		})

	const stream = new ReadableStream<Uint8Array>({
		async start(controller) {
			controller.enqueue(
				chunk([{ index: 0, delta: { role: "assistant" }, finish_reason: null }]),
			)

			try {
				for await (const part of result.fullStream) {
					switch (part.type) {
						case "text-delta":
							controller.enqueue(
								chunk([{
									index: 0,
									delta: { content: part.text },
									finish_reason: null,
								}]),
							)
							break

						case "tool-input-start": {
							const nextIndex = toolIndexes.size
							toolIndexes.set(part.id, nextIndex)
							controller.enqueue(
								chunk([{
									index: 0,
									delta: {
										tool_calls: [{
											index: nextIndex,
											id: part.id,
											type: "function",
											function: { name: part.toolName, arguments: "" },
										}],
									},
									finish_reason: null,
								}]),
							)
							break
						}

						case "tool-input-delta": {
							const index = toolIndexes.get(part.id)
							if (index == null) break
							toolsWithDeltas.add(part.id)
							controller.enqueue(
								chunk([{
									index: 0,
									delta: {
										tool_calls: [{
											index,
											function: { arguments: part.delta },
										}],
									},
									finish_reason: null,
								}]),
							)
							break
						}

						case "tool-call": {
							// কিছু মডেল (যেমন gpt-5.3-codex-spark) tool argument
							// delta ছাড়া একবারেই পাঠায় — তখন এখান থেকে পুরোটা দিই।
							const index = toolIndexes.get(part.toolCallId)
							if (index == null || toolsWithDeltas.has(part.toolCallId)) {
								break
							}
							controller.enqueue(
								chunk([{
									index: 0,
									delta: {
										tool_calls: [{
											index,
											function: { arguments: JSON.stringify(part.input) },
										}],
									},
									finish_reason: null,
								}]),
							)
							break
						}

						case "finish":
							controller.enqueue(
								chunk([{
									index: 0,
									delta: {},
									finish_reason: mapFinishReason(part.finishReason),
								}]),
							)
							controller.enqueue(chunk([], toUsage(part.totalUsage)))
							break

						case "error":
							throw part.error instanceof Error
								? part.error
								: new Error("Streaming chat completion failed.", {
									cause: part.error,
								})
					}
				}

				controller.enqueue(encodeDone())
				controller.close()
			} catch (error) {
				// স্ট্রিম শুরু হয়ে গেলে HTTP status বদলানো যায় না, তাই
				// OpenAI-র মতো একটা error ইভেন্ট পাঠিয়ে ভদ্রভাবে বন্ধ করি।
				controller.enqueue(
					encodeSse({
						error: {
							message: error instanceof Error
								? error.message
								: "Streaming chat completion failed.",
							type: "upstream_error",
						},
					}),
				)
				controller.enqueue(encodeDone())
				controller.close()
			}
		},
	})

	return new Response(stream, { status: 200, headers: sseHeaders })
}

export const handleChatCompletions = async (
	request: Request,
	provider: OpenAIOAuthProvider,
): Promise<Response> => {
	const body = await request.json().catch(() => undefined)

	if (!isChatRequest(body) || !Array.isArray(body.messages)) {
		return toErrorResponse("`messages` must be an array.")
	}

	if (body.stream === true) {
		return streamChatCompletions(body, provider)
	}

	const result = await generateText(toModelOptions(body, provider))
	return toChatCompletionResponse(result, body)
}
