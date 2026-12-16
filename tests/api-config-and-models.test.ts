import { describe, expect, test } from "bun:test"

import type { State } from "~/lib/state"
import type { Model } from "~/services/copilot/get-models"

import {
  copilotBaseUrl,
  copilotHeaders,
  deriveCopilotBaseUrlFromToken,
} from "~/lib/api-config"
import { state } from "~/lib/state"
import { server } from "~/server"

const makeCatalogModel = (
  id: string,
  type: string,
  supportedEndpoints?: Array<string>,
): Model => ({
  id,
  name: id,
  object: "model",
  preview: false,
  vendor: "Google",
  version: id,
  model_picker_enabled: true,
  supported_endpoints: supportedEndpoints,
  capabilities: {
    family: id,
    object: "model_capabilities",
    tokenizer: "o200k_base",
    type,
    limits: {
      max_context_window_tokens: 1_048_576,
      max_output_tokens: 65_536,
    },
    supports: {
      tool_calls: true,
      reasoning_effort: ["low", "medium", "high"],
    },
  },
})

describe("copilotBaseUrl and header updates", () => {
  test("derives API base URL from proxy-ep field in exchanged Copilot token", () => {
    expect(
      deriveCopilotBaseUrlFromToken(
        "tid=123;exp=999;proxy-ep=proxy.enterprise.githubcopilot.com;chat=1",
      ),
    ).toBe("https://api.enterprise.githubcopilot.com")

    expect(
      deriveCopilotBaseUrlFromToken("tid=123;exp=999;chat=1"),
    ).toBeUndefined()
  })

  test("prefers dynamic copilotApiBaseUrl when accountType is default individual", () => {
    const s: State = {
      accountType: "individual",
      copilotApiBaseUrl: "https://api.enterprise.githubcopilot.com",
      manualApprove: false,
      rateLimitWait: false,
      showToken: false,
    }
    expect(copilotBaseUrl(s)).toBe("https://api.enterprise.githubcopilot.com")
  })

  test("honors explicit non-individual accountType override when dynamic URL is absent", () => {
    const s: State = {
      accountType: "business",
      manualApprove: false,
      rateLimitWait: false,
      showToken: false,
    }
    expect(copilotBaseUrl(s)).toBe("https://api.business.githubcopilot.com")
  })

  test("sends updated 2026-08-01 x-github-api-version header", () => {
    const s: State = {
      accountType: "individual",
      copilotToken: "tok",
      vsCodeVersion: "1.115.0",
      manualApprove: false,
      rateLimitWait: false,
      showToken: false,
    }
    const headers = copilotHeaders(s)
    expect(headers["x-github-api-version"]).toBe("2026-08-01")
  })
})

describe("GET /v1/models filtering and metadata", () => {
  test("filters out internal non-supported endpoints while keeping chat, responses, and embedding models", async () => {
    state.models = {
      object: "list",
      data: [
        makeCatalogModel("gemini-4-carbon", "chat", [
          "/chat/completions",
          "/interactions",
        ]),
        makeCatalogModel("gpt-6-astra", "chat", [
          "/responses",
          "ws:/responses",
        ]),
        {
          ...makeCatalogModel("text-embedding-3-small", "embeddings"),
          capabilities: {
            family: "text-embedding-3-small",
            object: "model_capabilities",
            tokenizer: "cl100k_base",
            type: "embeddings",
          },
        },
        makeCatalogModel("gpt-6-luna-decisions", "chat", ["/v1/decisions"]),
        makeCatalogModel("microsoft-decision-1", "chat", ["/v1/systemone"]),
        makeCatalogModel("gpt-image-2.5-flare", "image", [
          "/v1/images/generations",
        ]),
      ],
    }

    const res = await server.request("/v1/models")
    expect(res.status).toBe(200)
    const body = (await res.json()) as {
      data: Array<{
        id: string
        context_window?: number
        max_output_tokens?: number
      }>
    }
    const ids = body.data.map((m) => m.id)

    expect(ids).toEqual([
      "gemini-4-carbon",
      "gpt-6-astra",
      "text-embedding-3-small",
    ])
    expect(body.data[0]?.context_window).toBe(1_048_576)
    expect(body.data[0]?.max_output_tokens).toBe(65_536)
  })
})
