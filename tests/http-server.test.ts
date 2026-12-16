import { sleep } from "bun"
import { expect, test } from "bun:test"
import { Hono } from "hono"
import { streamSSE } from "hono/streaming"
import { request } from "node:http"

import { serveHttp } from "../src/lib/http-server"

const readCompletion = (url: URL) =>
  new Promise<{ status: number | undefined; body: string }>(
    (resolve, reject) => {
      const clientRequest = request(
        url,
        {
          method: "POST",
          agent: false,
          signal: AbortSignal.timeout(22_000),
        },
        (response) => {
          let body = ""
          response.setEncoding("utf8")
          response.on("data", (chunk: string) => {
            body += chunk
          })
          response.on("error", reject)
          response.on("end", () => {
            resolve({ status: response.statusCode, body })
          })
        },
      )
      clientRequest.on("error", reject)
      clientRequest.end("{}")
    },
  )

test.each(["headers", "stream"] as const)(
  "keeps requests alive during a long wait for %s",
  async (pauseAt) => {
    const app = new Hono()
    app.post("/v1/chat/completions", async (context) => {
      if (pauseAt === "headers") await sleep(16_000)

      return streamSSE(context, async (stream) => {
        await stream.writeSSE({ data: "first" })
        if (pauseAt === "stream") await sleep(16_000)
        await stream.writeSSE({ data: "[DONE]" })
      })
    })

    const server = serveHttp({
      fetch: app.fetch,
      hostname: "127.0.0.1",
      port: 0,
      silent: true,
    })

    try {
      await server.ready()
      const response = await readCompletion(
        new URL("/v1/chat/completions", server.url),
      )
      expect(response.status).toBe(200)
      expect(response.body).toBe("data: first\n\ndata: [DONE]\n\n")
    } finally {
      await server.close(true)
    }
  },
  25_000,
)
