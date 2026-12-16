import consola from "consola"

import { copilotBaseUrl, copilotHeaders } from "~/lib/api-config"
import { clampReasoningEffort } from "~/lib/chat-completions-compat"
import { HTTPError } from "~/lib/error"
import { observeResponsesStream } from "~/lib/responses-stream"
import { state } from "~/lib/state"

import type { Model } from "./get-models"

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null

const sanitizeInputItem = (item: ResponsesInputItem): ResponsesInputItem => {
  if (!isRecord(item)) return item
  const isMessageItem =
    item.type === "message" || (item.type === undefined && Boolean(item.role))
  if (isMessageItem && "id" in item) {
    const { id: _id, ...rest } = item
    return rest
  }
  return item
}

export const normalizeResponsesPayloadForCopilot = (
  payload: ResponsesPayload,
  selectedModel?: Model,
): ResponsesPayload => {
  const {
    prompt_cache_key: _promptCacheKey,
    context_management: _contextManagement,
    include: _include,
    input,
    reasoning,
    ...rest
  } = payload

  const normalizedInput =
    Array.isArray(input) ? input.map((item) => sanitizeInputItem(item)) : input

  let normalizedReasoning: unknown = reasoning
  if (isRecord(reasoning)) {
    const rawEffort =
      typeof reasoning.effort === "string" ? reasoning.effort : undefined
    if (rawEffort !== undefined) {
      const clamped = clampReasoningEffort(rawEffort, selectedModel)
      if (clamped === undefined) {
        const { effort: _effort, ...restReasoning } = reasoning
        normalizedReasoning =
          Object.keys(restReasoning).length > 0 ? restReasoning : undefined
      } else {
        normalizedReasoning = {
          ...reasoning,
          effort: clamped,
        }
      }
    }
  }

  return {
    ...rest,
    ...(normalizedInput === undefined ? {} : { input: normalizedInput }),
    ...(normalizedReasoning === undefined ?
      {}
    : { reasoning: normalizedReasoning }),
  }
}

export const createResponses = async (payload: ResponsesPayload) => {
  if (!state.copilotToken) throw new Error("Copilot token not found")

  const headers: Record<string, string> = {
    ...copilotHeaders(state, hasVisionInput(payload.input)),
    "X-Initiator": isAgentCall(payload.input) ? "agent" : "user",
  }

  const response = await fetch(`${copilotBaseUrl(state)}/responses`, {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  })

  if (!response.ok) {
    consola.error("Failed to create response", response)
    throw new HTTPError("Failed to create response", response)
  }

  return observeResponsesStream(response, payload.model)
}

export interface ResponsesPayload {
  model: string
  input?: string | Array<ResponsesInputItem> | null
  stream?: boolean | null
  tools?: Array<ResponsesTool> | null
  tool_choice?: string | Record<string, unknown> | null
  [key: string]: unknown
}

export interface ResponsesInputItem {
  role?: string
  type?: string
  content?: string | Array<ResponsesContentPart> | null
  [key: string]: unknown
}

export interface ResponsesContentPart {
  type?: string
  [key: string]: unknown
}

export interface ResponsesTool {
  type?: string
  [key: string]: unknown
}

const isAgentCall = (input: ResponsesPayload["input"]) => {
  if (!Array.isArray(input)) return false

  return input.some((item) => {
    if (item.role && ["assistant", "tool"].includes(item.role)) {
      return true
    }

    if (
      item.type
      && [
        "computer_call",
        "computer_call_output",
        "custom_tool_call",
        "custom_tool_call_output",
        "function_call",
        "function_call_output",
        "reasoning",
      ].includes(item.type)
    ) {
      return true
    }

    return false
  })
}

const hasVisionInput = (input: ResponsesPayload["input"]) => {
  if (!Array.isArray(input)) return false

  return input.some((item) => {
    if (item.type === "input_image") return true

    return (
      Array.isArray(item.content)
      && item.content.some((contentPart) =>
        ["image_url", "input_image"].includes(contentPart.type ?? ""),
      )
    )
  })
}
