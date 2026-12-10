import { afterAll, afterEach, expect, spyOn, test } from "bun:test"
import consola from "consola"

import { observeResponsesStream } from "../src/lib/responses-stream"

const errorSpy = spyOn(consola, "error").mockImplementation(
  Object.assign(() => {}, { raw: () => {} }),
)

afterAll(() => {
  errorSpy.mockRestore()
})

afterEach(() => {
  errorSpy.mockClear()
})

const makeResponse = (chunks: Array<string | Uint8Array>) =>
  new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) {
          controller.enqueue(
            typeof chunk === "string" ? new TextEncoder().encode(chunk) : chunk,
          )
        }
        controller.close()
      },
    }),
    {
      headers: {
        "content-type": "text/event-stream",
        "x-request-id": "request-123",
      },
    },
  )

test("logs upstream failure details while preserving SSE bytes and headers", async () => {
  const source =
    'event: response.failed\ndata: {"type":"response.failed","response":{"error":{"code":"invalid_context","message":"Context rejected"},"output":[{"text":"private conversation"}]}}\n\n'
  const response = observeResponsesStream(
    makeResponse([source.slice(0, 35), source.slice(35)]),
    "gpt-test",
  )

  expect(await response.text()).toBe(source)
  expect(response.status).toBe(200)
  expect(response.headers.get("x-request-id")).toBe("request-123")
  expect(errorSpy).toHaveBeenCalledWith("Upstream Responses stream failed", {
    model: "gpt-test",
    requestId: "request-123",
    event: "response.failed",
    error: { code: "invalid_context", message: "Context rejected" },
  })
  expect(JSON.stringify(errorSpy.mock.calls)).not.toContain(
    "private conversation",
  )
})

test("logs error events with multiline data and CRLF split across chunks", async () => {
  const source =
    'event: error\r\ndata: {"error":\r\ndata: {"message":"upstream failure"}}\r\n\r\n'
  const chunks = Array.from(source)
  const response = observeResponsesStream(makeResponse(chunks), "gpt-test")

  expect(await response.text()).toBe(source)
  expect(errorSpy).toHaveBeenCalledTimes(1)
  expect(errorSpy.mock.calls[0]?.[1]).toMatchObject({
    event: "error",
    error: { message: "upstream failure" },
  })
})

test("detects failures identified only by the JSON type", async () => {
  const source = 'data: {"type":"error","message":"upstream failure"}\n\n'
  expect(
    await observeResponsesStream(makeResponse([source]), "gpt-test").text(),
  ).toBe(source)
  expect(errorSpy.mock.calls[0]?.[1]).toMatchObject({
    event: "error",
    error: { message: "upstream failure" },
  })
})

test("does not log successful events or split UTF-8 content", async () => {
  const source =
    'data: {"type":"response.output_text.delta","delta":"\\u4f60\\u597d"}\n\ndata: {"type":"response.completed"}\n\n'
  const bytes = new TextEncoder().encode(source)
  const response = observeResponsesStream(
    makeResponse(Array.from(bytes, (byte) => new Uint8Array([byte]))),
    "gpt-test",
  )

  expect(await response.text()).toBe(source)
  expect(errorSpy).not.toHaveBeenCalled()
})

test("oversized events do not prevent logging later failures", async () => {
  const chunks = [
    'event: response.completed\ndata: {"output":"',
    "x".repeat(70 * 1024),
    '"}\n\n',
    'event: error\ndata: {"message":"later failure"}\n\n',
  ]
  expect(
    await observeResponsesStream(makeResponse(chunks), "gpt-test").text(),
  ).toBe(chunks.join(""))
  expect(errorSpy).toHaveBeenCalledTimes(1)
  expect(errorSpy.mock.calls[0]?.[1]).toMatchObject({
    error: { message: "later failure" },
  })
})

test("reports malformed failure events without interrupting passthrough", async () => {
  const source = "event: error\ndata: not JSON\n\n"
  expect(
    await observeResponsesStream(makeResponse([source]), "gpt-test").text(),
  ).toBe(source)
  expect(errorSpy).toHaveBeenCalledWith(
    "Upstream Responses stream failed (invalid JSON)",
    expect.objectContaining({ event: "error" }),
  )
})

test("passes through non-SSE responses unchanged", () => {
  const response = Response.json({ id: "response-123" })
  expect(observeResponsesStream(response, "gpt-test")).toBe(response)
  expect(errorSpy).not.toHaveBeenCalled()
})
