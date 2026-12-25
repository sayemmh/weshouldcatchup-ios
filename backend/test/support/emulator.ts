import { spawn } from "node:child_process";
import { createServer, type AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import type { TestProject } from "vitest/node";
import { findEmulator } from "../../scripts/emulator.mjs";

declare module "vitest" {
  export interface ProvidedContext {
    firestoreHost: string;
  }
}

const RULES = fileURLToPath(new URL("../../firestore.rules", import.meta.url));

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** Starts one Firestore emulator for all test files. Each test uses its own project id. */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  const jar = await findEmulator();
  const host = `127.0.0.1:${await freePort()}`;
  const child = spawn(
    "java",
    ["-jar", jar, "--host", "127.0.0.1", "--port", host.split(":")[1]!, "--rules", RULES],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  let output = "";
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-4000);
    });
  }
  let exited = false;
  child.once("error", (err) => (output += String(err)));
  const exit = new Promise<void>((resolve) => child.once("close", () => resolve()));
  void exit.then(() => (exited = true));

  const deadline = Date.now() + 60_000;
  for (;;) {
    const ready = await fetch(`http://${host}/`).then((r) => r.ok, () => false);
    if (ready) break;
    if (exited || Date.now() > deadline) {
      child.kill();
      throw new Error(`The Firestore emulator did not start. It needs Java 21.\n${output}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }

  project.provide("firestoreHost", host);
  return async () => {
    child.kill();
    await exit;
  };
}
