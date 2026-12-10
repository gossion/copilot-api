import consola from "consola"

const MAX_EVENT_LENGTH = 64 * 1024

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null

interface StreamContext {
  model: string
  requestId: string | null
}

interface StreamEvent {
  event: string
  data: string
  oversized: boolean
}

function getErrorDetails(result: Record<string, unknown>) {
  const resultResponse = isRecord(result.response) ? result.response : {}
  let error = result
  if (isRecord(result.error)) error = result.error
  if (isRecord(resultResponse.error)) error = resultResponse.error
  const details: Record<string, string> = {}
  for (const key of ["code", "type", "message", "param"]) {
    const value = error[key]
    if (typeof value === "string") details[key] = value.slice(0, 2048)
  }
  return details
}

function logEvent(
  { event, data, oversized }: StreamEvent,
  context: StreamContext,
) {
  const failureEvent = event === "error" || event === "response.failed"
  if (oversized || !data) {
    if (failureEvent) {
      consola.error(
        oversized ?
          "Upstream Responses stream failed (event too large)"
        : "Upstream Responses stream failed",
        { ...context, event },
      )
    }
    return
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(data)
  } catch {
    if (failureEvent) {
      consola.error("Upstream Responses stream failed (invalid JSON)", {
        ...context,
        event,
      })
    }
    return
  }
  if (
    !failureEvent
    && (!isRecord(parsed)
      || (parsed.type !== "error" && parsed.type !== "response.failed"))
  ) {
    return
  }

  const result = isRecord(parsed) ? parsed : {}
  consola.error("Upstream Responses stream failed", {
    ...context,
    event: event || result.type,
    error: getErrorDetails(result),
  })
}

function createEventObserver(
  onEvent: (event: string, data: string, oversized: boolean) => void,
) {
  let pending = ""
  let skipLF = false
  let discardLine = false
  let oversized = false
  let event = ""
  let data = ""

  const inspectEvent = () => {
    onEvent(event, data, oversized)
    event = ""
    data = ""
    oversized = false
  }

  const inspectLine = (line: string) => {
    if (!line) {
      inspectEvent()
      return
    }
    const separator = line.indexOf(":")
    if (separator < 1) return
    const field = line.slice(0, separator)
    const value = line.slice(separator + 1).replace(/^ /, "")
    if (field === "event") event = value
    if (field === "data" && !oversized) {
      if (data.length + value.length + 1 > MAX_EVENT_LENGTH) {
        oversized = true
        data = ""
      } else {
        data += `${value}\n`
      }
    }
  }

  return (text: string) => {
    let next = text
    if (skipLF && text) {
      if (text.startsWith("\n")) next = text.slice(1)
      skipLF = false
    }
    pending += next
    let newline: RegExpExecArray | null
    while ((newline = /\r\n|\r|\n/.exec(pending))) {
      const line = pending.slice(0, newline.index)
      const ending = newline[0]
      pending = pending.slice(newline.index + ending.length)
      skipLF = ending === "\r" && pending.length === 0
      if (!discardLine && line.length <= MAX_EVENT_LENGTH) {
        inspectLine(line)
      } else {
        oversized = true
      }
      discardLine = false
    }
    if (pending.length > MAX_EVENT_LENGTH) {
      pending = ""
      discardLine = true
      oversized = true
    }
  }
}

export function observeResponsesStream(response: Response, model: string) {
  if (
    !response.body
    || !response.headers.get("content-type")?.includes("text/event-stream")
  ) {
    return response
  }

  const context = {
    model,
    requestId:
      response.headers.get("x-request-id")
      ?? response.headers.get("x-github-request-id"),
  }
  const decoder = new TextDecoder()
  const inspectText = createEventObserver((event, data, oversized) => {
    logEvent({ event, data, oversized }, context)
  })
  const body = response.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        inspectText(decoder.decode(chunk, { stream: true }))
        controller.enqueue(chunk)
      },
      flush() {
        inspectText(`${decoder.decode()}\n\n`)
      },
    }),
  )

  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  })
}
