import type { FastifyBaseLogger } from "fastify";

export interface Ticker {
  /** Stops and waits for a tick that is already running. */
  stop(): Promise<void>;
}

/** Firestore can take minutes to give up on a call. Being around must not wait that long. */
export const GIVE_UP_AFTER_MS = 60_000;

/**
 * Ticks every `intervalMs`, but never starts a tick before the last one is done. A tick that is
 * still stuck after a minute is left behind, which is safe because jobs are claimed.
 */
export function startTicker(
  tick: () => Promise<unknown>,
  intervalMs: number,
  log: Pick<FastifyBaseLogger, "error">,
): Ticker {
  let running: Promise<void> | null = null;

  const tickOnce = async (): Promise<void> => {
    let timer: NodeJS.Timeout | undefined;
    const stuck = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error("A tick got stuck")), GIVE_UP_AFTER_MS);
    });
    try {
      await Promise.race([tick(), stuck]);
    } catch (err) {
      log.error({ err }, "Tick failed");
    } finally {
      clearTimeout(timer);
    }
  };

  const timer = setInterval(() => {
    running ??= tickOnce().finally(() => {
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
