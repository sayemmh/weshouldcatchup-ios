import type { FastifyBaseLogger } from "fastify";

export interface Ticker {
  /** Stops and waits for a tick that is already running. */
  stop(): Promise<void>;
}

/** Ticks every `intervalMs`, but never starts a tick before the last one is done. */
export function startTicker(
  tick: () => Promise<unknown>,
  intervalMs: number,
  log: Pick<FastifyBaseLogger, "error">,
): Ticker {
  let running: Promise<void> | null = null;
  const timer = setInterval(() => {
    running ??= tick()
      .then(() => undefined)
      .catch((err: unknown) => log.error({ err }, "Tick failed"))
      .finally(() => {
        running = null;
      });
  }, intervalMs);

  return {
    async stop() {
      clearInterval(timer);
      await running;
    },
  };
}
