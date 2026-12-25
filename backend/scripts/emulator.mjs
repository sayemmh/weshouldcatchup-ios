// Finds the Firestore emulator, downloading it once to .cache/ (git-ignored). It needs Java 21.
//
//   node scripts/emulator.mjs             print the path, downloading if needed
//   FIRESTORE_EMULATOR_JAR=/path/to.jar   use this file instead

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const VERSION = "1.20.4";
const SHA256 = "049ee7814741b481ae5becfdaa7b55693bdf7a03363cd184e35c36c1595a9643";
const FILE = `cloud-firestore-emulator-v${VERSION}.jar`;
const URL_BASE = "https://storage.googleapis.com/firebase-preview-drop/emulator";
const CACHE = resolve(dirname(fileURLToPath(import.meta.url)), "..", ".cache");

async function sha256(path) {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}

/** @returns {Promise<string>} the path of the jar */
export async function findEmulator() {
  const override = process.env.FIRESTORE_EMULATOR_JAR;
  if (override) {
    if (!existsSync(override)) throw new Error(`FIRESTORE_EMULATOR_JAR not found: ${override}`);
    return resolve(override);
  }
  const jar = join(CACHE, FILE);
  if (existsSync(jar)) return jar;

  mkdirSync(CACHE, { recursive: true });
  const partial = `${jar}.${process.pid}.partial`;
  console.error(`Downloading the Firestore emulator ${VERSION} (130 MB)...`);
  try {
    // curl rather than fetch, because it honours proxy settings everywhere.
    execFileSync("curl", ["-fsSL", "--retry", "3", "-o", partial, `${URL_BASE}/${FILE}`], {
      stdio: ["ignore", "ignore", "inherit"],
    });
    const actual = await sha256(partial);
    if (actual !== SHA256) throw new Error(`Unexpected emulator checksum: ${actual}`);
    renameSync(partial, jar);
  } finally {
    rmSync(partial, { force: true });
  }
  return jar;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  console.log(await findEmulator());
}
