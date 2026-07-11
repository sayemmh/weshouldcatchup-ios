import "dotenv/config";
import { readFileSync, existsSync } from "fs";
import { resolve } from "path";
import Fastify from "fastify";
import cors from "@fastify/cors";
import admin from "firebase-admin";

import { startSweeper } from "./services/sweeper.js";
import liveRoutes from "./routes/live.js";
import callsRoutes from "./routes/calls.js";
import catchupsRoutes from "./routes/catchups.js";
import queueRoutes from "./routes/queue.js";
import recatchRoutes from "./routes/recatch.js";
import historyRoutes from "./routes/history.js";
import profileRoutes from "./routes/profile.js";
import waitlistRoutes from "./routes/waitlist.js";
import reportRoutes from "./routes/report.js";

// ---------------------------------------------------------------------------
// Firebase Admin Initialization
// ---------------------------------------------------------------------------

// On Cloud Run, use Application Default Credentials (no key file needed).
// Locally, load the service-account.json key file.
const serviceAccountPath = resolve(
  process.env.GOOGLE_APPLICATION_CREDENTIALS || "./service-account.json",
);

if (existsSync(serviceAccountPath)) {
  const serviceAccount = JSON.parse(readFileSync(serviceAccountPath, "utf-8"));
  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount),
    projectId: process.env.FIREBASE_PROJECT_ID,
  });
} else {
  admin.initializeApp({
    projectId: process.env.FIREBASE_PROJECT_ID,
  });
}

// ---------------------------------------------------------------------------
// Fastify Server
// ---------------------------------------------------------------------------

const server = Fastify({
  logger: true,
});

// Register CORS so the mobile/web clients can talk to us.
await server.register(cors, {
  origin: true, // reflect the request origin – fine for dev; lock down in prod
});

// ---------------------------------------------------------------------------
// Register Route Plugins
// ---------------------------------------------------------------------------

await server.register(liveRoutes);
await server.register(callsRoutes);
await server.register(catchupsRoutes);
await server.register(queueRoutes);
await server.register(recatchRoutes);
await server.register(historyRoutes);
await server.register(profileRoutes);
await server.register(waitlistRoutes);
await server.register(reportRoutes);

// ---------------------------------------------------------------------------
// Health check
// ---------------------------------------------------------------------------

server.get("/health", async () => ({ status: "ok" }));

// ---------------------------------------------------------------------------
// Start Server
// ---------------------------------------------------------------------------

const PORT = Number(process.env.PORT) || 8080;

try {
  await server.listen({ port: PORT, host: "0.0.0.0" });
  server.log.info(`Server listening on port ${PORT}`);
  // Self-healing sweep: reconstructs rotation loops after restarts and drives
  // the "still around?" soft check-in. Requires min/max-instances=1 on Cloud Run.
  startSweeper();
} catch (err) {
  server.log.error(err);
  process.exit(1);
}

// ---------------------------------------------------------------------------
// Graceful Shutdown
// ---------------------------------------------------------------------------

const shutdown = async (signal: string) => {
  server.log.info(`Received ${signal}. Shutting down gracefully...`);
  await server.close();
  process.exit(0);
};

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
