import { spawn } from "node:child_process";
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";
import { toIso } from "../../src/domain/timing.js";
import { toFcmMessage } from "../../src/services/push.js";
import { createWorld, type World } from "../support/world.js";

// Runs the app's own code (WSCUCore) against this server. Needs Swift 6.
// The scenarios are in WSCUCore/Tests/WSCUCoreTests/WholeSystemTests.swift.

const PACKAGE = fileURLToPath(new URL("../../../WSCUCore", import.meta.url));

/** Lets the Swift side move time and collect the notifications each phone would have got. */
async function control(world: World): Promise<string> {
  const http: HttpServer = createServer((request, response) => {
    const ms = Number(/^\/run\/(\d+)$/.exec(request.url ?? "")?.[1] ?? NaN);
    const work = async () => {
      if (Number.isNaN(ms)) throw new Error(`Unknown control: ${request.url}`);
      await world.server.idle();
      await world.run(ms);
      await world.server.idle();
      const pushes = world.notifier.pushes.map((push) => ({
        to: push.to,
        type: push.type,
        ...(push.type === "live_activity"
          ? { lockScreen: push.state }
          : { data: toFcmMessage(push).data }),
      }));
      world.notifier.clear();
      return { now: toIso(world.clock.now()), pushes };
    };
    work().then(
      (body) => response.setHeader("content-type", "application/json").end(JSON.stringify(body)),
      (err: unknown) => response.writeHead(500).end(String(err)),
    );
  });
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => new Promise<void>((resolve) => http.close(() => resolve())));
  return `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
}

it("the app works against this server", async () => {
  const world = await createWorld();
  const api = await world.server.app.listen({ port: 0, host: "127.0.0.1" });
  const scratch = process.env.SWIFT_SCRATCH_PATH;
  const swift = spawn(
    "swift",
    [
      "test",
      ...["--package-path", PACKAGE],
      ...["--filter", "WholeSystemTests"],
      ...(scratch ? ["--scratch-path", scratch] : []),
    ],
    {
      stdio: "inherit",
      env: { ...process.env, WSCU_TEST_API: api, WSCU_TEST_CONTROL: await control(world) },
    },
  );
  onTestFinished(() => void swift.kill());
  const code = await new Promise<number | null>((resolve, reject) => {
    swift.once("error", reject);
    swift.once("exit", resolve);
  });
  expect(code).toBe(0);
});
