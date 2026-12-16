import type { Context } from "hono"

import { awaitApproval } from "~/lib/approval"
import { checkRateLimit } from "~/lib/rate-limit"
import { state } from "~/lib/state"
import {
  createResponses,
  normalizeResponsesPayloadForCopilot,
  type ResponsesPayload,
} from "~/services/copilot/create-responses"

export async function handleResponses(c: Context) {
  await checkRateLimit(state)

  const rawPayload = await c.req.json<ResponsesPayload>()
  const selectedModel = state.models?.data.find(
    (model) => model.id === rawPayload.model,
  )
  const payload = normalizeResponsesPayloadForCopilot(rawPayload, selectedModel)

  if (state.manualApprove) await awaitApproval()

  const response = await createResponses(payload)
  return new Response(response.body, {
    status: response.status,
    headers: new Headers(response.headers),
  })
}
