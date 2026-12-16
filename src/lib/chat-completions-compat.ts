import type {
  ChatCompletionChunk,
  ChatCompletionResponse,
  ChatCompletionsPayload,
  ExtraContent,
  Message,
  ToolCall,
} from "~/services/copilot/create-chat-completions"
import type { Model } from "~/services/copilot/get-models"

const EFFORT_LADDER = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
] as const

const extractThoughtSignature = (
  extraContent?: ExtraContent,
): string | undefined => {
  if (!extraContent) return undefined
  const nested = extraContent.google?.thought_signature
  if (typeof nested === "string" && nested.trim()) return nested
  const flat = extraContent.thought_signature
  if (typeof flat === "string" && flat.trim()) return flat
  return undefined
}

const buildExtraContent = (signature: string): ExtraContent => ({
  google: { thought_signature: signature },
})

const extractMessageSignature = (message: Message): string | undefined => {
  if (message.reasoning_opaque?.trim()) {
    return message.reasoning_opaque
  }

  const fromMessage = extractThoughtSignature(message.extra_content)
  if (fromMessage) return fromMessage

  if (message.tool_calls) {
    for (const toolCall of message.tool_calls) {
      const fromToolExtra = extractThoughtSignature(toolCall.extra_content)
      if (fromToolExtra) return fromToolExtra
      if (toolCall.function.thought_signature?.trim()) {
        return toolCall.function.thought_signature
      }
    }
  }

  return undefined
}

const sanitizeToolCallForCopilot = (toolCall: ToolCall): ToolCall => {
  const { extra_content: _extraContent, ...restToolCall } = toolCall
  const { thought_signature: _thoughtSignature, ...restFunction } =
    toolCall.function
  return {
    ...restToolCall,
    function: restFunction,
  }
}

const normalizeMessageForCopilot = (message: Message): Message => {
  if (message.role !== "assistant") {
    return message
  }

  const signature = extractMessageSignature(message)
  const readableReasoning =
    message.reasoning_text
    ?? message.reasoning_content
    ?? message.reasoning
    ?? undefined

  const {
    reasoning_content: _rc,
    reasoning: _r,
    reasoning_details: _rd,
    extra_content: _ec,
    reasoning_opaque: _ro,
    reasoning_text: _rt,
    tool_calls,
    ...rest
  } = message

  const normalized: Message = {
    ...rest,
    ...(tool_calls ?
      { tool_calls: tool_calls.map((tc) => sanitizeToolCallForCopilot(tc)) }
    : {}),
  }

  if (signature) {
    normalized.reasoning_opaque = signature
    if (typeof readableReasoning === "string" && readableReasoning.length > 0) {
      normalized.reasoning_text = readableReasoning
    }
  }

  return normalized
}

export const clampReasoningEffort = (
  requested: string | null | undefined,
  model?: Model,
): string | undefined => {
  if (!requested) return undefined
  const normalized = requested.trim().toLowerCase()
  if (!normalized) return undefined

  if (!model) {
    return normalized
  }

  const supportedRaw = model.capabilities.supports?.reasoning_effort
  if (!supportedRaw || supportedRaw.length === 0) {
    return undefined
  }

  const supported = supportedRaw.map((level) => level.trim().toLowerCase())
  if (supported.includes(normalized)) {
    return normalized
  }

  const requestedIdx = EFFORT_LADDER.indexOf(
    normalized as (typeof EFFORT_LADDER)[number],
  )
  if (requestedIdx === -1) {
    return supported.includes("medium") ? "medium" : supported[0]
  }

  // Disabled / floor requests ("none", "minimal") lift to the lowest supported effort
  const rankedSupported = supported
    .map((level) => ({
      level,
      idx: EFFORT_LADDER.indexOf(level as (typeof EFFORT_LADDER)[number]),
    }))
    .filter((entry) => entry.idx !== -1)
    .sort((a, b) => a.idx - b.idx)

  if (rankedSupported.length === 0) {
    return supported[0]
  }

  const lowerOrEqual = rankedSupported.filter(
    (entry) => entry.idx <= requestedIdx && entry.level !== "none",
  )
  if (lowerOrEqual.length > 0) {
    return lowerOrEqual.at(-1)?.level
  }

  const nonNone = rankedSupported.find((entry) => entry.level !== "none")
  return (nonNone ?? rankedSupported[0]).level
}

export const normalizeChatCompletionPayloadForCopilot = (
  payload: ChatCompletionsPayload,
  selectedModel?: Model,
): ChatCompletionsPayload => {
  const messages = payload.messages.map((msg) =>
    normalizeMessageForCopilot(msg),
  )
  const { reasoning_effort, ...restPayload } = payload
  const clampedEffort = clampReasoningEffort(reasoning_effort, selectedModel)

  return {
    ...restPayload,
    messages,
    ...(clampedEffort === undefined ? {} : { reasoning_effort: clampedEffort }),
  }
}

export const normalizeChatCompletionResponseForClient = (
  response: ChatCompletionResponse,
): ChatCompletionResponse => {
  return {
    ...response,
    choices: response.choices.map((choice) => {
      const { message } = choice
      const reasoningContent =
        message.reasoning_content ?? message.reasoning_text
      const opaque = message.reasoning_opaque
      const extraContent =
        message.extra_content
        ?? (opaque ? buildExtraContent(opaque) : undefined)
      const toolCalls =
        opaque && message.tool_calls ?
          message.tool_calls.map((tc) => ({
            ...tc,
            extra_content: tc.extra_content ?? buildExtraContent(opaque),
          }))
        : message.tool_calls

      return {
        ...choice,
        message: {
          ...message,
          ...(reasoningContent === undefined ?
            {}
          : { reasoning_content: reasoningContent }),
          ...(extraContent === undefined ?
            {}
          : { extra_content: extraContent }),
          ...(toolCalls === undefined ? {} : { tool_calls: toolCalls }),
        },
      }
    }),
  }
}

export const normalizeChatCompletionChunkForClient = (
  chunk: ChatCompletionChunk,
): ChatCompletionChunk => {
  if (chunk.choices.length === 0) {
    return chunk
  }

  return {
    ...chunk,
    choices: chunk.choices.map((choice) => {
      const { delta } = choice
      const reasoningContent = delta.reasoning_content ?? delta.reasoning_text
      const opaque = delta.reasoning_opaque
      const extraContent =
        delta.extra_content ?? (opaque ? buildExtraContent(opaque) : undefined)

      if (reasoningContent === undefined && extraContent === undefined) {
        return choice
      }

      return {
        ...choice,
        delta: {
          ...delta,
          ...(reasoningContent === undefined ?
            {}
          : { reasoning_content: reasoningContent }),
          ...(extraContent === undefined ?
            {}
          : { extra_content: extraContent }),
        },
      }
    }),
  }
}
