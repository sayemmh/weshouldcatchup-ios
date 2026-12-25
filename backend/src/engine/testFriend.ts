import { transact, type Context } from "../context.js";
import { MINUTE, SECOND } from "../domain/timing.js";
import { TEST_FRIEND_ID as ME, TEST_FRIEND_NAME } from "../domain/testFriend.js";
import type { Notifier, Push } from "../services/push.js";
import type { Voice } from "../services/voice.js";
import { Invites, Users, otherIn, parseUser } from "../store/model.js";
import { pairsOf } from "../store/queries.js";
import { startAround, stopAround } from "./around.js";
import { acceptOffer, heartbeat, hangUp, joinCall, joinedCall } from "./calls.js";
import { answerRequest, setRhythm } from "./friends.js";

const ANSWERS_AFTER_MS = 3 * SECOND;
const COMES_AROUND_AFTER_MS = 1 * MINUTE;
const AROUND_MINUTES = 2;
const HEARTBEAT_EVERY_MS = 30 * SECOND;
const TRIES = 3;
/** The engine only tells people who have a phone. This stands in for one. */
const PHONE = "test-friend";

export type Wait = (ms: number) => Promise<void>;
const realWait: Wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref());

/**
 * Plays the part of a phone for one made-up person. It hears about things through the same
 * notifications as everyone else and answers with the same actions, so a call with it exercises
 * the real thing.
 *
 * What it plans to do next lives only in memory. If the server restarts meanwhile, an offer to it
 * runs out or a call with it ends, as with a phone that lost its connection.
 */
export class TestFriend {
  private readonly reacting = new Set<Promise<void>>();

  constructor(
    private readonly ctx: Context,
    private readonly voice: Voice,
    private readonly linkToken: string,
    private readonly wait: Wait = realWait,
  ) {}

  /** Creates the person and their link, and answers anyone who asked while the server was down. */
  async start(): Promise<void> {
    await transact(this.ctx, async (unit) => {
      const me = (await unit.get(Users, ME)) ?? unit.create(Users, { ...parseUser(ME, {}), createdAt: unit.nowIso });
      const link = await unit.get(Invites, this.linkToken);
      if (link && link.inviterId !== ME) throw new Error("The test friend's link belongs to someone");
      if (me.linkToken && me.linkToken !== this.linkToken) {
        await unit.get(Invites, me.linkToken);
        unit.delete(Invites, me.linkToken);
      }
      Object.assign(me, {
        displayName: TEST_FRIEND_NAME,
        fcmToken: PHONE,
        discoverable: false,
        linkToken: this.linkToken,
      });
      if (!link) {
        unit.create(Invites, {
          id: this.linkToken,
          kind: "reusable",
          inviterId: ME,
          name: null,
          phoneKey: null,
          status: "open",
          createdAt: unit.nowIso,
          expiresAt: null,
          acceptedBy: null,
        });
      }
    });
    const waiting = await pairsOf(this.ctx.db, ME, ["requested"]);
    for (const pair of waiting) if (pair.requestedBy !== ME) await this.befriend(pair.id);
  }

  /** Every notification for the test friend ends up here instead of at Apple. */
  hear(push: Push): void {
    const reaction = this.react(push)
      .catch((err: unknown) => {
        this.ctx.log.warn({ err, push: push.type }, "The test friend could not answer");
      })
      .finally(() => this.reacting.delete(reaction));
    this.reacting.add(reaction);
  }

  /** Waits until it has nothing left to do, which includes the rest of any call. */
  async idle(): Promise<void> {
    while (this.reacting.size > 0) await Promise.all(this.reacting);
  }

  private async react(push: Push): Promise<void> {
    switch (push.type) {
      case "friend_request":
        return this.befriend(push.catchupId);
      case "offer": {
        await this.wait(ANSWERS_AFTER_MS);
        const { callId } = await this.persist(() => acceptOffer(this.ctx, ME, push.offerId));
        if (!(await this.talk(callId, true))) return;
        await this.wait(COMES_AROUND_AFTER_MS);
        return this.comeAroundFor(push.fromId);
      }
      case "call_ready":
        await this.talk(push.callId, false);
        return stopAround(this.ctx, ME);
      case "check_in":
        return stopAround(this.ctx, ME);
    }
  }

  /** Ready to talk again right away, unless the other person chooses otherwise. */
  private async befriend(catchupId: string): Promise<void> {
    await this.persist(() => answerRequest(this.ctx, ME, catchupId, true));
    await this.persist(() => setRhythm(this.ctx, ME, catchupId, 0));
  }

  /** Resolves to whether they really talked. */
  private async talk(callId: string, comingBack: boolean): Promise<boolean> {
    let beating: NodeJS.Timeout | undefined;
    try {
      const { agoraChannel: channel, agoraToken: token, uid } = await joinCall(this.ctx, ME, callId);
      await this.voice.talk({ channel, token, uid, comingBack }, () => {
        this.persist(() => joinedCall(this.ctx, ME, callId)).catch((err: unknown) => {
          this.ctx.log.warn({ err }, "The test friend could not say it joined");
        });
        beating = setInterval(() => {
          heartbeat(this.ctx, ME, callId).catch(() => {}); // The call is over, or the next one works.
        }, HEARTBEAT_EVERY_MS);
      });
    } catch (err) {
      this.ctx.log.warn({ err }, "The test friend could not talk");
    } finally {
      clearInterval(beating);
    }
    const call = await this.persist(() => hangUp(this.ctx, ME, callId));
    return call.connectedAt !== null;
  }

  /** Around for a moment, so this one person gets the notification a friend would cause. */
  private async comeAroundFor(friendId: string): Promise<void> {
    const pairs = await pairsOf(this.ctx.db, ME, ["active"]);
    const everyoneElse = pairs.map((pair) => otherIn(pair, ME)).filter((id) => id !== friendId);
    await this.persist(() => startAround(this.ctx, ME, AROUND_MINUTES, everyoneElse));
  }

  /** There is nobody to tap again, so it tries again by itself. */
  private async persist<T>(action: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await action();
      } catch (err) {
        if (attempt >= TRIES || (err as { status?: number }).status) throw err;
        await this.wait(attempt * SECOND);
      }
    }
  }
}

/** Sends the test friend's notifications to it, and everyone else's on to their phones. */
export function withTestFriend(notifier: Notifier, hear: (push: Push) => void): Notifier {
  return {
    async send(push) {
      if (push.to !== ME) return notifier.send(push);
      hear(push);
      return "sent";
    },
  };
}
