import { serve, type ServerOptions } from "srvx"

export const serveHttp = (
  options: Pick<ServerOptions, "fetch" | "port" | "hostname" | "silent">,
) =>
  serve({
    ...options,
    bun: {
      idleTimeout: 0,
    },
  })
