import type { Context } from "hono"

import consola from "consola"
import { streamSSE, type SSEMessage } from "hono/streaming"

import { awaitApproval } from "~/lib/approval"
import {
  normalizeChatCompletionChunkForClient,
  normalizeChatCompletionPayloadForCopilot,
  normalizeChatCompletionResponseForClient,
} from "~/lib/chat-completions-compat"
import { checkRateLimit } from "~/lib/rate-limit"
import { state } from "~/lib/state"
import { getTokenCount } from "~/lib/tokenizer"
import { isNullish } from "~/lib/utils"
import {
  createChatCompletions,
  type ChatCompletionChunk,
  type ChatCompletionResponse,
  type ChatCompletionsPayload,
} from "~/services/copilot/create-chat-completions"

export async function handleCompletion(c: Context) {
  await checkRateLimit(state)

  let payload = await c.req.json<ChatCompletionsPayload>()
  consola.debug("Request payload:", JSON.stringify(payload).slice(-400))

  // Find the selected model
  const selectedModel = state.models?.data.find(
    (model) => model.id === payload.model,
  )

  payload = normalizeChatCompletionPayloadForCopilot(payload, selectedModel)

  // Calculate and display token count
  try {
    if (selectedModel) {
      const tokenCount = await getTokenCount(payload, selectedModel)
      consola.info("Current token count:", tokenCount)
    } else {
      consola.warn("No model selected, skipping token count calculation")
    }
  } catch (error) {
    consola.warn("Failed to calculate token count:", error)
  }

  if (state.manualApprove) await awaitApproval()

  if (isNullish(payload.max_tokens)) {
    payload = {
      ...payload,
      max_tokens: selectedModel?.capabilities.limits?.max_output_tokens,
    }
    consola.debug("Set max_tokens to:", JSON.stringify(payload.max_tokens))
  }

  // LiteLLM may send both fields when translating an OpenAI-compatible
  // request. The Copilot upstream rejects that combination; its newer
  // models require max_completion_tokens, so retain that field when present.
  if (!isNullish(payload.max_completion_tokens)) {
    const { max_tokens: _maxTokens, ...normalizedPayload } = payload
    payload = normalizedPayload
    consola.debug("Dropped max_tokens in favor of max_completion_tokens")
  }

  const response = await createChatCompletions(payload)

  if (isNonStreaming(response)) {
    const normalizedResponse =
      normalizeChatCompletionResponseForClient(response)
    consola.debug("Non-streaming response:", JSON.stringify(normalizedResponse))
    return c.json(normalizedResponse)
  }

  consola.debug("Streaming response")
  return streamSSE(c, async (stream) => {
    for await (const chunk of response) {
      consola.debug("Streaming chunk:", JSON.stringify(chunk))
      if (chunk.data && chunk.data !== "[DONE]") {
        try {
          const parsed = JSON.parse(chunk.data) as ChatCompletionChunk
          const normalized = normalizeChatCompletionChunkForClient(parsed)
          await stream.writeSSE({
            ...(chunk as SSEMessage),
            data: JSON.stringify(normalized),
          })
          continue
        } catch {
          // Fall through and forward raw SSE frame unchanged
        }
      }
      await stream.writeSSE(chunk as SSEMessage)
    }
  })
}

const isNonStreaming = (
  response: Awaited<ReturnType<typeof createChatCompletions>>,
): response is ChatCompletionResponse => Object.hasOwn(response, "choices")
