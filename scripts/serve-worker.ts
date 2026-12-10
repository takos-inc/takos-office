/**
 * Bun HTTP runner for the built unified Takos Office Worker (`dist/worker.js`).
 * Used by the Docker image so `/`, `/docs`, `/slide`, `/sheet`, `/api/*`,
 * `/mcp`, and `/healthz` are all served from one container process.
 */

const workerModule = (await import("../dist/worker.js")) as {
  default: {
    fetch(
      request: Request,
      env: Record<string, string | undefined>,
      ctx: { waitUntil(promise: Promise<unknown>): void },
    ): Response | Promise<Response>;
  };
};

const port = Number(process.env.PORT ?? "8787");
const hostname = process.env.HOST ?? "0.0.0.0";
const shutdownGraceMs = Number(process.env.SHUTDOWN_GRACE_MS ?? "15000");

const server = Bun.serve({
  port,
  hostname,
  fetch(request) {
    const ctx = {
      waitUntil(promise: Promise<unknown>) {
        void promise.catch((error) => {
          console.error("takos-office.background_task_error", error);
        });
      },
    };
    return workerModule.default.fetch(request, process.env, ctx);
  },
});

console.log(
  JSON.stringify({
    event: "takos-office.listening",
    url: server.url.href,
  }),
);

const shutdown = (signal: string) => {
  const timer = setTimeout(() => process.exit(1), shutdownGraceMs);
  timer.unref?.();
  void server.stop(false);
  console.log(JSON.stringify({ event: "takos-office.shutdown", signal }));
  process.exit(0);
};

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
