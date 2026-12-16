import { expect, mock, test } from "bun:test"

import { state } from "../src/lib/state"
import {
  createResponses,
  type ResponsesPayload,
} from "../src/services/copilot/create-responses"

state.copilotToken = "test-token"
state.vsCodeVersion = "1.0.0"
state.accountType = "individual"

const fetchMock = mock(
  (
    _url: string,
    _opts?: { headers?: Record<string, string>; body?: string },
  ) => {
    return new Response(
      JSON.stringify({ id: "resp_123", object: "response" }),
      {
        status: 200,
        headers: {
          "content-type": "application/json",
        },
      },
    )
  },
)

// @ts-expect-error - Mock fetch doesn't implement all fetch properties
;(globalThis as unknown as { fetch: typeof fetch }).fetch = fetchMock

test("proxies responses requests to the upstream responses endpoint", async () => {
  fetchMock.mockClear()

  const payload: ResponsesPayload = {
    model: "gpt-test",
    input: "hi",
  }

  const response = await createResponses(payload)

  expect(fetchMock).toHaveBeenCalledTimes(1)
  expect(fetchMock.mock.calls[0]?.[0]).toBe(
    "https://api.githubcopilot.com/responses",
  )
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ id: "resp_123", object: "response" })

  const headers = (
    fetchMock.mock.calls[0]?.[1] as { headers: Record<string, string> }
  ).headers
  expect(headers["X-Initiator"]).toBe("user")
})

test("marks responses requests with tool outputs as agent-initiated", async () => {
  fetchMock.mockClear()

  const payload: ResponsesPayload = {
    model: "gpt-test",
    input: [
      {
        type: "function_call_output",
        call_id: "call_123",
        output: "ok",
      },
    ],
  }

  await createResponses(payload)

  const headers = (
    fetchMock.mock.calls[0]?.[1] as { headers: Record<string, string> }
  ).headers
  expect(headers["X-Initiator"]).toBe("agent")
})

test("normalizes Responses payload for Copilot upstream quirks via /v1/responses", async () => {
  const { server } = await import("../src/server")
  fetchMock.mockClear()

  state.models = {
    object: "list",
    data: [
      {
        id: "gpt-6-astra",
        name: "GPT-6 Astra",
        object: "model",
        preview: false,
        vendor: "OpenAI",
        version: "gpt-6-astra",
        model_picker_enabled: true,
        supported_endpoints: ["/responses"],
        capabilities: {
          family: "gpt-6",
          object: "model_capabilities",
          tokenizer: "o200k_base",
          type: "chat",
          limits: { max_context_window_tokens: 1_050_000 },
          supports: {
            reasoning_effort: ["low", "medium", "high", "xhigh", "max"],
          },
        },
      },
    ],
  }

  const res = await server.request("/v1/responses", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model: "gpt-6-astra",
      prompt_cache_key: "hermes-cache-1",
      context_management: [{ type: "compaction" }],
      include: ["reasoning.encrypted_content"],
      reasoning: { effort: "none", summary: "auto" },
      input: [
        { id: "msg_123", role: "user", content: "hello" },
        { id: "msg_456", type: "message", role: "assistant", content: "hi" },
      ],
    }),
  })

  expect(res.status).toBe(200)
  expect(fetchMock).toHaveBeenCalledTimes(1)
  const sentBody = JSON.parse(
    fetchMock.mock.calls[0]?.[1]?.body ?? "{}",
  ) as Record<string, unknown>

  expect("prompt_cache_key" in sentBody).toBe(false)
  expect("context_management" in sentBody).toBe(false)
  expect("include" in sentBody).toBe(false)
  expect(sentBody.reasoning).toEqual({ effort: "low", summary: "auto" })

  const sentInput = sentBody.input as Array<Record<string, unknown>>
  expect("id" in sentInput[0]).toBe(false)
  expect("id" in sentInput[1]).toBe(false)
})
