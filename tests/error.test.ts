import { describe, expect, spyOn, test, afterAll } from "bun:test"
import consola from "consola"
import { Hono } from "hono"

import { forwardError, HTTPError } from "~/lib/error"

const errorSpy = spyOn(consola, "error").mockImplementation(
  Object.assign(() => {}, { raw: () => {} }),
)

afterAll(() => {
  errorSpy.mockRestore()
})

describe("forwardError", () => {
  test("preserves structured upstream OpenAI error objects without double-encoding", async () => {
    const app = new Hono()
    app.get("/fail", async (c) => {
      const upstream = new Response(
        JSON.stringify({
          error: {
            message:
              'reasoning_effort "none" is not supported by model gemini-4-carbon; supported values: [low medium high]',
            code: "invalid_reasoning_effort",
            param: "reasoning_effort",
            type: "invalid_request_error",
          },
        }),
        { status: 400, headers: { "content-type": "application/json" } },
      )
      return await forwardError(c, new HTTPError("Failed", upstream))
    })

    const res = await app.request("/fail")
    expect(res.status).toBe(400)
    const body = (await res.json()) as {
      error: {
        message: string
        code?: string
        param?: string
        type?: string
      }
    }
    expect(body.error.code).toBe("invalid_reasoning_effort")
    expect(body.error.param).toBe("reasoning_effort")
    expect(body.error.type).toBe("invalid_request_error")
    expect(body.error.message).toContain('reasoning_effort "none"')
  })

  test("wraps plain-text upstream errors in an OpenAI-compatible error envelope", async () => {
    const app = new Hono()
    app.get("/fail-text", async (c) => {
      const upstream = new Response("Bad gateway upstream", { status: 502 })
      return await forwardError(c, new HTTPError("Failed", upstream))
    })

    const res = await app.request("/fail-text")
    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({
      error: {
        message: "Bad gateway upstream",
        type: "error",
      },
    })
  })
})
