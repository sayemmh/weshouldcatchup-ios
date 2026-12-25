import { SECOND } from "../domain/timing.js";

export interface VoiceCall {
  channel: string;
  token: string;
  uid: number;
  /** Whether to mention that the test friend will be around soon. */
  comingBack: boolean;
}

export interface Voice {
  /** Resolves when the call is over. `onJoined` runs once it is in the voice channel. */
  talk(call: VoiceCall, onJoined: () => void): Promise<void>;
}

/** The service gives up on its own after a few minutes; this is for when it hangs. */
const LONGEST_TALK_MS = 330 * SECOND;
const IDENTITY_URL =
  "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/identity";

/** Asks the service in `test-friend/` to join. Cloud Run lets it in by this server's identity. */
export class VoiceService implements Voice {
  constructor(
    private readonly url: string,
    private readonly appId: string,
    private readonly identity = identityToken,
  ) {}

  async talk({ channel, token, uid, comingBack }: VoiceCall, onJoined: () => void): Promise<void> {
    const response = await fetch(`${this.url}/talk`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${await this.identity(this.url)}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ appId: this.appId, channel, token, uid, comingBack }),
      signal: AbortSignal.timeout(LONGEST_TALK_MS),
    });
    if (!response.ok || !response.body) {
      throw new Error(`The test friend's voice answered ${response.status}`);
    }
    let said = "";
    let joined = false;
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      said += chunk;
      if (!joined && said.startsWith("joined\n")) {
        joined = true;
        onJoined();
      }
    }
    if (!said.endsWith("done\n")) throw new Error("The test friend's voice was cut off");
  }
}

/** Google's own way for one of our services to prove to another who it is. */
async function identityToken(audience: string): Promise<string> {
  const response = await fetch(`${IDENTITY_URL}?audience=${encodeURIComponent(audience)}`, {
    headers: { "Metadata-Flavor": "Google" },
    signal: AbortSignal.timeout(5 * SECOND),
  });
  if (!response.ok) throw new Error(`No identity token (${response.status})`);
  return response.text();
}
