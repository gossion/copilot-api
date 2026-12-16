import consola from "consola"
import { events } from "fetch-event-stream"

import { copilotHeaders, copilotBaseUrl } from "~/lib/api-config"
import { HTTPError } from "~/lib/error"
import { state } from "~/lib/state"

export const createChatCompletions = async (
  payload: ChatCompletionsPayload,
) => {
  if (!state.copilotToken) throw new Error("Copilot token not found")

  const enableVision = payload.messages.some(
    (x) =>
      typeof x.content !== "string"
      && x.content?.some((x) => x.type === "image_url"),
  )

  // Agent/user check for X-Initiator header
  // Determine if any message is from an agent ("assistant" or "tool")
  const isAgentCall = payload.messages.some((msg) =>
    ["assistant", "tool"].includes(msg.role),
  )

  // Build headers and add X-Initiator
  const headers: Record<string, string> = {
    ...copilotHeaders(state, enableVision),
    "X-Initiator": isAgentCall ? "agent" : "user",
  }

  const requestHeaders =
    payload.stream ?
      {
        ...headers,
        accept: "text/event-stream",
      }
    : headers

  const response = await fetch(`${copilotBaseUrl(state)}/chat/completions`, {
    method: "POST",
    headers: requestHeaders,
    body: JSON.stringify(payload),
  })

  if (!response.ok) {
    consola.error("Failed to create chat completions", response)
    throw new HTTPError("Failed to create chat completions", response)
  }

  if (payload.stream) {
    return observeChatCompletionStream(
      events(response),
      payload.model,
      headers["x-request-id"],
    )
  }

  return (await response.json()) as ChatCompletionResponse
}

interface ChatCompletionStreamEvent {
  data?: string
  event?: string
  id?: string | number
  retry?: number
}

async function* observeChatCompletionStream(
  stream: AsyncIterable<ChatCompletionStreamEvent>,
  model: string,
  requestId?: string,
) {
  let done = false
  try {
    for await (const event of stream) {
      if (event.data === "[DONE]") done = true
      yield event
    }
  } catch (error) {
    consola.error("Upstream Chat Completions stream failed", {
      model,
      requestId,
      error: error instanceof Error ? error.message : String(error),
    })
    throw error
  } finally {
    if (!done) {
      consola.error("Upstream Chat Completions stream ended without DONE", {
        model,
        requestId,
      })
    }
  }
}

// Streaming types

export interface ChatCompletionChunk {
  id: string
  object: "chat.completion.chunk"
  created: number
  model: string
  choices: Array<Choice>
  system_fingerprint?: string
  usage?: {
    prompt_tokens: number
    completion_tokens: number
    total_tokens: number
    prompt_tokens_details?: {
      cached_tokens: number
    }
    completion_tokens_details?: {
      accepted_prediction_tokens: number
      rejected_prediction_tokens: number
    }
  }
}

export interface ExtraContent {
  google?: {
    thought_signature?: string
  }
  thought_signature?: string
  [key: string]: unknown
}

interface Delta {
  content?: string | null
  role?: "user" | "assistant" | "system" | "tool"
  refusal?: string | null
  reasoning_text?: string | null
  reasoning_opaque?: string | null
  reasoning_content?: string | null
  extra_content?: ExtraContent
  tool_calls?: Array<{
    index: number
    id?: string
    type?: "function"
    extra_content?: ExtraContent
    function?: {
      name?: string
      arguments?: string
      thought_signature?: string
    }
  }>
}

interface Choice {
  index: number
  delta: Delta
  finish_reason: "stop" | "length" | "tool_calls" | "content_filter" | null
  logprobs: object | null
}

// Non-streaming types

export interface ChatCompletionResponse {
  id: string
  object: "chat.completion"
  created: number
  model: string
  choices: Array<ChoiceNonStreaming>
  system_fingerprint?: string
  usage?: {
    prompt_tokens: number
    completion_tokens: number
    total_tokens: number
    reasoning_tokens?: number
    prompt_tokens_details?: {
      cached_tokens: number
    }
  }
}

interface ResponseMessage {
  role: "assistant"
  content: string | null
  refusal?: string | null
  reasoning_text?: string | null
  reasoning_opaque?: string | null
  reasoning_content?: string | null
  extra_content?: ExtraContent
  tool_calls?: Array<ToolCall>
}

interface ChoiceNonStreaming {
  index: number
  message: ResponseMessage
  logprobs: object | null
  finish_reason: "stop" | "length" | "tool_calls" | "content_filter"
}

// Payload types

export interface ChatCompletionsPayload {
  messages: Array<Message>
  model: string
  temperature?: number | null
  top_p?: number | null
  max_tokens?: number | null
  max_completion_tokens?: number | null
  stop?: string | Array<string> | null
  n?: number | null
  stream?: boolean | null

  frequency_penalty?: number | null
  presence_penalty?: number | null
  logit_bias?: Record<string, number> | null
  logprobs?: boolean | null
  response_format?: {
    type: "text" | "json_object" | "json_schema"
    json_schema?: unknown
  } | null
  seed?: number | null
  tools?: Array<Tool> | null
  tool_choice?:
    | "none"
    | "auto"
    | "required"
    | { type: "function"; function: { name: string } }
    | null
  parallel_tool_calls?: boolean | null
  reasoning_effort?: string | null
  stream_options?: { include_usage?: boolean } | null
  user?: string | null
}

export interface Tool {
  type: "function"
  function: {
    name: string
    description?: string
    parameters: Record<string, unknown>
  }
}

export interface Message {
  role: "user" | "assistant" | "system" | "tool" | "developer"
  content: string | Array<ContentPart> | null

  name?: string
  tool_calls?: Array<ToolCall>
  tool_call_id?: string
  reasoning_text?: string
  reasoning_opaque?: string
  reasoning_content?: string | null
  reasoning?: string | null
  reasoning_details?: Array<Record<string, unknown>> | null
  extra_content?: ExtraContent
}

export interface ToolCall {
  id: string
  type: "function"
  index?: number
  extra_content?: ExtraContent
  function: {
    name: string
    arguments: string
    thought_signature?: string
  }
}

export type ContentPart = TextPart | ImagePart

export interface TextPart {
  type: "text"
  text: string
}

export interface ImagePart {
  type: "image_url"
  image_url: {
    url: string
    detail?: "low" | "high" | "auto"
  }
}
