import "dotenv/config";
import { existsSync } from "node:fs";
import { applicationDefault, cert, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { getMessaging } from "firebase-admin/messaging";
import { readConfig } from "./config.js";
import { SECOND } from "./domain/timing.js";
import { buildServer } from "./server.js";
import { AgoraTokens } from "./services/agora.js";
import { FirebaseAuth } from "./services/auth.js";
import { NoEmail, ResendEmail } from "./services/email.js";
import { FcmNotifier } from "./services/push.js";
import { VoiceService } from "./services/voice.js";
import { startTicker } from "./ticker.js";

const TICK_EVERY_MS = 3 * SECOND;
/** Cloud Run kills the process after 10 seconds. Unfinished timers stay due for the next one. */
const SHUT_DOWN_WITHIN_MS = 8 * SECOND;

const config = readConfig(process.env);
const { credentialsPath } = config;
const firebase = initializeApp({
  credential:
    credentialsPath && existsSync(credentialsPath) ? cert(credentialsPath) : applicationDefault(),
  ...(config.firebaseProjectId ? { projectId: config.firebaseProjectId } : {}),
});

const { app, tick, idle, testFriend } = await buildServer({
  db: getFirestore(firebase),
  auth: new FirebaseAuth(getAuth(firebase)),
  notifier: new FcmNotifier(getMessaging(firebase)),
  tokens: new AgoraTokens(config.agoraAppId, config.agoraAppCertificate),
  email: config.resendApiKey ? new ResendEmail(config.resendApiKey) : new NoEmail(),
  phoneHashKey: config.phoneHashKey,
  ownerEmail: config.ownerEmail,
  allowAnonymousAuth: config.allowAnonymousAuth,
  testFriend: config.testFriend && {
    voice: new VoiceService(config.testFriend.url, config.agoraAppId),
    linkToken: config.testFriend.linkToken,
  },
});

if (!config.resendApiKey || !config.ownerEmail) {
  app.log.warn("RESEND_API_KEY or OWNER_EMAIL is not set: reports are stored but not emailed");
}
if (config.allowAnonymousAuth) app.log.warn("Anonymous sign-in is allowed");

await app.listen({ port: config.port, host: "0.0.0.0" });
const ticker = startTicker(() => tick(), TICK_EVERY_MS, app.log);

testFriend
  ?.start()
  .catch((err: unknown) => app.log.error({ err }, "The test friend could not start"));

// A stray rejection inside a library must not take down everyone's calls.
process.on("unhandledRejection", (err) => app.log.error({ err }, "Unhandled rejection"));

let stopping = false;
async function shutDown(): Promise<void> {
  if (stopping) return;
  stopping = true;
  setTimeout(() => {
    app.log.warn("Shut down before everything had finished");
    process.exit(1);
  }, SHUT_DOWN_WITHIN_MS).unref();
  await Promise.all([ticker.stop(), app.close()]);
  await idle();
  process.exit(0);
}
process.on("SIGINT", () => void shutDown());
process.on("SIGTERM", () => void shutDown());
