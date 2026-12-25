import { expect, test } from "vitest";
import { createWorld } from "../support/world.js";

test("smoke", async () => {
  const world = await createWorld();
  await world.people("ana", "ben");
  await world.friends("ana", "ben");
  const started = await world.as("ana").post("/around/start", { durationMinutes: 60 });
  expect(started.status, JSON.stringify(started.body)).toBe(200);
  await world.tick();
  console.log(world.notifier.pushes, (await world.as("ana").get("/me")).body, (await world.as("ben").get("/me")).body.incomingOffers, await world.jobs());
  const offer = world.notifier.to("ben", "offer")[0]!;
  console.log((await world.as("ben").post(`/offers/${offer.offerId}/accept`)));
});
