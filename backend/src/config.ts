export interface Config {
  port: number;
  firebaseProjectId: string | undefined;
  /** A service account file, for running locally. Cloud Run needs none. */
  credentialsPath: string | undefined;
  agoraAppId: string;
  agoraAppCertificate: string;
  phoneHashKey: string;
  resendApiKey: string | null;
  ownerEmail: string | null;
  allowAnonymousAuth: boolean;
  /** Where the test friend's voice runs, and the token of the link that adds it. */
  testFriend: { url: string; linkToken: string } | null;
}

/** Fails at startup, so a deploy with something missing never takes traffic. */
export function readConfig(env: NodeJS.ProcessEnv): Config {
  const missing: string[] = [];
  const required = (name: string): string => {
    const value = env[name]?.trim();
    if (!value) missing.push(name);
    return value ?? "";
  };
  const config: Config = {
    port: Number(env.PORT) || 8080,
    firebaseProjectId: env.FIREBASE_PROJECT_ID?.trim() || undefined,
    credentialsPath: env.GOOGLE_APPLICATION_CREDENTIALS?.trim() || undefined,
    agoraAppId: required("AGORA_APP_ID"),
    agoraAppCertificate: required("AGORA_APP_CERTIFICATE"),
    phoneHashKey: required("PHONE_HASH_KEY"),
    resendApiKey: env.RESEND_API_KEY?.trim() || null,
    ownerEmail: env.OWNER_EMAIL?.trim() || null,
    allowAnonymousAuth: env.ALLOW_ANONYMOUS_AUTH === "true",
    testFriend:
      env.TEST_FRIEND_URL && env.TEST_FRIEND_LINK
        ? { url: env.TEST_FRIEND_URL.trim().replace(/\/$/, ""), linkToken: env.TEST_FRIEND_LINK.trim() }
        : null,
  };
  if (missing.length > 0) {
    throw new Error(`Missing environment variables: ${missing.join(", ")}`);
  }
  if (config.phoneHashKey.length < 32) {
    throw new Error("PHONE_HASH_KEY must be at least 32 characters");
  }
  return config;
}
