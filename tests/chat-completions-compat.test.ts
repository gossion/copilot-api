import { describe, expect, test } from "bun:test"

import type {
  ChatCompletionChunk,
  ChatCompletionResponse,
  ChatCompletionsPayload,
} from "~/services/copilot/create-chat-completions"
import type { Model } from "~/services/copilot/get-models"

import {
  normalizeChatCompletionChunkForClient,
  normalizeChatCompletionPayloadForCopilot,
  normalizeChatCompletionResponseForClient,
} from "~/lib/chat-completions-compat"

const makeModel = (
  id: string,
  reasoningEfforts?: Array<string>,
  maxOutputTokens: number = 64_000,
): Model => ({
  id,
  name: id,
  object: "model",
  preview: false,
  vendor: "Google",
  version: id,
  model_picker_enabled: true,
  supported_endpoints: ["/chat/completions"],
  capabilities: {
    family: id,
    object: "model_capabilities",
    tokenizer: "o200k_base",
    type: "chat",
    limits: {
      max_context_window_tokens: 1_000_000,
      max_output_tokens: maxOutputTokens,
    },
    supports: {
      tool_calls: true,
      parallel_tool_calls: true,
      ...(reasoningEfforts ? { reasoning_effort: reasoningEfforts } : {}),
    },
  },
})

describe("normalizeChatCompletionResponseForClient", () => {
  test("maps Copilot reasoning_text and reasoning_opaque onto OpenAI/Hermes compatible fields", () => {
    const upstream: ChatCompletionResponse = {
      id: "chatcmpl-gemini",
      object: "chat.completion",
      created: 123,
      model: "gemini-4-carbon",
      choices: [
        {
          index: 0,
          finish_reason: "tool_calls",
          logprobs: null,
          message: {
            role: "assistant",
            content: "",
            reasoning_text: "Thinking about Tokyo weather...",
            reasoning_opaque: "ENC_SIG_123",
            tool_calls: [
              {
                id: "call_1",
                type: "function",
                function: {
                  name: "get_weather",
                  arguments: '{"city":"Tokyo"}',
                },
              },
            ],
          },
        },
      ],
    }

    const normalized = normalizeChatCompletionResponseForClient(upstream)
    const msg = normalized.choices[0].message

    expect(msg.reasoning_content).toBe("Thinking about Tokyo weather...")
    expect(msg.extra_content).toEqual({
      google: { thought_signature: "ENC_SIG_123" },
    })
    expect(msg.tool_calls?.[0].extra_content).toEqual({
      google: { thought_signature: "ENC_SIG_123" },
    })
  })
})

describe("normalizeChatCompletionChunkForClient", () => {
  test("mirrors streamed reasoning_text to reasoning_content and reasoning_opaque to extra_content", () => {
    const textChunk: ChatCompletionChunk = {
      id: "c1",
      object: "chat.completion.chunk",
      created: 1,
      model: "gemini-4-carbon",
      choices: [
        {
          index: 0,
          finish_reason: null,
          logprobs: null,
          delta: {
            role: "assistant",
            content: null,
            reasoning_text: "Step 1",
          },
        },
      ],
    }

    const opaqueChunk: ChatCompletionChunk = {
      id: "c1",
      object: "chat.completion.chunk",
      created: 1,
      model: "gemini-4-carbon",
      choices: [
        {
          index: 0,
          finish_reason: "stop",
          logprobs: null,
          delta: {
            role: "assistant",
            content: null,
            reasoning_opaque: "STREAM_SIG_456",
          },
        },
      ],
    }

    const outText = normalizeChatCompletionChunkForClient(textChunk)
    expect(outText.choices[0].delta.reasoning_content).toBe("Step 1")

    const outOpaque = normalizeChatCompletionChunkForClient(opaqueChunk)
    expect(outOpaque.choices[0].delta.extra_content).toEqual({
      google: { thought_signature: "STREAM_SIG_456" },
    })
  })
})

describe("normalizeChatCompletionPayloadForCopilot", () => {
  test("restores reasoning_opaque and reasoning_text from Hermes replayed Gemini signatures and strips unsupported replay fields", () => {
    const model = makeModel("gemini-4-carbon", ["low", "medium", "high"])
    const payload: ChatCompletionsPayload = {
      model: "gemini-4-carbon",
      reasoning_effort: "high",
      messages: [
        { role: "user", content: "Check Tokyo weather" },
        {
          role: "assistant",
          content: "",
          reasoning_content: "Thinking about Tokyo weather...",
          extra_content: {
            google: { thought_signature: "ENC_SIG_MSG" },
          },
          tool_calls: [
            {
              id: "call_1",
              type: "function",
              extra_content: {
                google: { thought_signature: "ENC_SIG_TC" },
              },
              function: {
                name: "get_weather",
                arguments: '{"city":"Tokyo"}',
              },
            },
          ],
        },
        {
          role: "tool",
          tool_call_id: "call_1",
          content: '{"temp":22}',
        },
      ],
    }

    const normalized = normalizeChatCompletionPayloadForCopilot(payload, model)
    const assistant = normalized.messages[1]

    expect(assistant.reasoning_opaque).toBe("ENC_SIG_MSG")
    expect(assistant.reasoning_text).toBe("Thinking about Tokyo weather...")
    expect("reasoning_content" in assistant).toBe(false)
    expect("extra_content" in assistant).toBe(false)
    expect("extra_content" in (assistant.tool_calls?.[0] ?? {})).toBe(false)
  })

  test("falls back to tool_call extra_content signature when message-level signature is absent", () => {
    const model = makeModel("gemini-4-carbon", ["low", "medium", "high"])
    const payload: ChatCompletionsPayload = {
      model: "gemini-4-carbon",
      messages: [
        { role: "user", content: "Check Tokyo weather" },
        {
          role: "assistant",
          content: null,
          reasoning_content: "Tool thought",
          tool_calls: [
            {
              id: "call_1",
              type: "function",
              extra_content: {
                google: { thought_signature: "ONLY_ON_TC" },
              },
              function: {
                name: "get_weather",
                arguments: '{"city":"Tokyo"}',
              },
            },
          ],
        },
      ],
    }

    const normalized = normalizeChatCompletionPayloadForCopilot(payload, model)
    const assistant = normalized.messages[1]

    expect(assistant.reasoning_opaque).toBe("ONLY_ON_TC")
    expect(assistant.reasoning_text).toBe("Tool thought")
  })

  test("clamps unsupported reasoning_effort values to model capabilities", () => {
    const carbon = makeModel("gemini-4-carbon", ["low", "medium", "high"])
    const nonReasoning = makeModel("gpt-4.1")

    const noneClamped = normalizeChatCompletionPayloadForCopilot(
      {
        model: "gemini-4-carbon",
        reasoning_effort: "none",
        messages: [{ role: "user", content: "title" }],
      },
      carbon,
    )
    expect(noneClamped.reasoning_effort).toBe("low")

    const xhighClamped = normalizeChatCompletionPayloadForCopilot(
      {
        model: "gemini-4-carbon",
        reasoning_effort: "xhigh",
        messages: [{ role: "user", content: "solve" }],
      },
      carbon,
    )
    expect(xhighClamped.reasoning_effort).toBe("high")

    const strippedForChatOnly = normalizeChatCompletionPayloadForCopilot(
      {
        model: "gpt-4.1",
        reasoning_effort: "none",
        messages: [{ role: "user", content: "hello" }],
      },
      nonReasoning,
    )
    expect("reasoning_effort" in strippedForChatOnly).toBe(false)
  })
})

describe("POST /v1/chat/completions handler integration", () => {
  test("normalizes inbound Hermes Gemini replay and outbound SSE reasoning chunks", async () => {
    const { server } = await import("~/server")
    const { state } = await import("~/lib/state")

    state.copilotToken = "test-token"
    state.vsCodeVersion = "1.115.0"
    state.accountType = "individual"
    state.models = {
      object: "list",
      data: [makeModel("gemini-4-carbon", ["low", "medium", "high"], 64_000)],
    }

    let capturedBody: Record<string, unknown> | undefined
    const globalObj = globalThis as unknown as { fetch: typeof fetch }
    const originalFetch = globalObj.fetch
    // @ts-expect-error - Mock fetch doesn't implement preconnect property
    globalObj.fetch = (_url: string, init?: RequestInit) => {
      const rawBody = typeof init?.body === "string" ? init.body : "{}"
      capturedBody = JSON.parse(rawBody) as Record<string, unknown>
      const sse = [
        'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"gemini-4-carbon","choices":[{"index":0,"delta":{"role":"assistant","content":null,"reasoning_text":"Thought 1"},"finish_reason":null,"logprobs":null}]}\n\n',
        'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"gemini-4-carbon","choices":[{"index":0,"delta":{"content":"Done","reasoning_opaque":"SIG_FINAL"},"finish_reason":"stop","logprobs":null}]}\n\n',
        "data: [DONE]\n\n",
      ].join("")
      return Promise.resolve(
        new Response(sse, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        }),
      )
    }

    try {
      const response = await server.request("/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "gemini-4-carbon",
          stream: true,
          reasoning_effort: "none",
          messages: [
            { role: "user", content: "hi" },
            {
              role: "assistant",
              content: "",
              reasoning_content: "Prev thought",
              extra_content: { google: { thought_signature: "PREV_SIG" } },
            },
            { role: "user", content: "next" },
          ],
        }),
      })

      expect(response.status).toBe(200)
      const text = await response.text()
      expect(capturedBody?.reasoning_effort).toBe("low")
      const sentMessages = capturedBody?.messages as Array<
        Record<string, unknown>
      >
      expect(sentMessages[1].reasoning_opaque).toBe("PREV_SIG")
      expect(sentMessages[1].reasoning_text).toBe("Prev thought")
      expect("extra_content" in sentMessages[1]).toBe(false)

      expect(text).toContain('"reasoning_content":"Thought 1"')
      expect(text).toContain('"thought_signature":"SIG_FINAL"')
      expect(text).toContain("data: [DONE]")
    } finally {
      globalObj.fetch = originalFetch
    }
  })
})
