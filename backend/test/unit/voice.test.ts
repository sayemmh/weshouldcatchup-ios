import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, onTestFinished, test, vi } from "vitest";
import { VoiceService } from "../../src/services/voice.js";

const CALL = { channel: "wscu_1", token: "token", uid: 2, comingBack: true };

async function service(answer: RequestListener): Promise<VoiceService> {
  const server = createServer(answer);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => void server.close());
  const { port } = server.address() as AddressInfo;
  return new VoiceService(`http://127.0.0.1:${port}`, "app", async (audience) => `me-for-${audience}`);
}

test("asks with proof of who is asking, and says when it joined", async () => {
  let finish = () => {};
  let asked: { path?: string; proof?: string; body?: unknown } = {};
  const voice = await service((request, response) => {
    let body = "";
    request.on("data", (part: Buffer) => (body += part.toString()));
    request.on("end", () => {
      asked = { path: request.url!, proof: request.headers.authorization!, body: JSON.parse(body) };
      response.write("joi"); // However the network cuts it up.
      setTimeout(() => response.write("ned\n"), 5);
      finish = () => response.end("done\n");
    });
  });
  const onJoined = vi.fn();
  let over = false;
  const talking = voice.talk(CALL, onJoined).then(() => (over = true));
  await vi.waitFor(() => expect(onJoined).toHaveBeenCalledTimes(1));
  expect(over).toBe(false);
  finish();
  await talking;
  expect(onJoined).toHaveBeenCalledTimes(1);
  expect(asked).toEqual({
    path: "/talk",
    proof: expect.stringMatching(/^Bearer me-for-http:\/\/127/),
    body: { appId: "app", ...CALL },
  });
});

test("fails if the service could not join, or stopped half way", async () => {
  const onJoined = vi.fn();
  const refuses = await service((_, response) => void response.writeHead(502).end());
  await expect(refuses.talk(CALL, onJoined)).rejects.toThrow("502");
  expect(onJoined).not.toHaveBeenCalled();

  const stops = await service((_, response) => void response.end("joined\n"));
  await expect(stops.talk(CALL, onJoined)).rejects.toThrow("cut off");
  expect(onJoined).toHaveBeenCalledTimes(1);
});
