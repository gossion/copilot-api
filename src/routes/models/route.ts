import { Hono } from "hono"

import type { Model } from "~/services/copilot/get-models"

import { forwardError } from "~/lib/error"
import { state } from "~/lib/state"
import { cacheModels } from "~/lib/utils"

const SUPPORTED_PROXY_ENDPOINTS = new Set([
  "/chat/completions",
  "/v1/chat/completions",
  "/responses",
  "/v1/responses",
  "/v1/messages",
  "/embeddings",
  "/v1/embeddings",
])

const isSupportedProxyModel = (model: Model): boolean => {
  const endpoints = model.supported_endpoints
  if (!endpoints || endpoints.length === 0) {
    return true
  }
  return endpoints.some((ep) => SUPPORTED_PROXY_ENDPOINTS.has(ep.trim()))
}

export const modelRoutes = new Hono()

modelRoutes.get("/", async (c) => {
  try {
    if (!state.models) {
      // This should be handled by startup logic, but as a fallback.
      await cacheModels()
    }

    const models = state.models?.data
      .filter((model) => isSupportedProxyModel(model))
      .map((model) => {
        const limits = model.capabilities.limits
        const contextWindow =
          limits?.max_context_window_tokens ?? limits?.max_prompt_tokens
        return {
          id: model.id,
          object: "model",
          type: "model",
          created: 0, // No date available from source
          created_at: new Date(0).toISOString(), // No date available from source
          owned_by: model.vendor,
          display_name: model.name,
          ...(contextWindow === undefined ?
            {}
          : { context_window: contextWindow }),
          ...(limits?.max_output_tokens === undefined ?
            {}
          : { max_output_tokens: limits.max_output_tokens }),
        }
      })

    return c.json({
      object: "list",
      data: models,
      has_more: false,
    })
  } catch (error) {
    return await forwardError(c, error)
  }
})
