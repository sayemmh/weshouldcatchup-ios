import type { FastifyRequest } from "fastify";

/** Ids we hand out and Firebase user ids. The pattern also keeps slashes out of paths. */
const id = { type: "string", pattern: "^[A-Za-z0-9_-]{1,128}$" } as const;

export const params = (...names: string[]) => ({
  type: "object",
  required: names,
  properties: Object.fromEntries(names.map((name) => [name, id])),
});

export const body = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: "object",
  required,
  properties,
  additionalProperties: false,
});

export const userId = id;
export const phoneHash = { type: "string", pattern: "^[0-9a-f]{64}$" } as const;
/** Checked again once tidied; this only stops absurd input early. */
export const name = { type: "string", minLength: 1, maxLength: 200 } as const;
export const pushToken = { type: "string", pattern: "^[\\x21-\\x7e]{1,4096}$" } as const;

const minute = (minimum: number, maximum: number) => ({ type: "integer", minimum, maximum });
export const quietTimes = {
  type: "array",
  maxItems: 20,
  items: {
    type: "object",
    required: ["startMinute", "endMinute", "days"],
    additionalProperties: false,
    properties: {
      startMinute: minute(0, 1439),
      endMinute: minute(0, 1440),
      days: {
        type: "array",
        minItems: 1,
        maxItems: 7,
        uniqueItems: true,
        items: { type: "integer", minimum: 0, maximum: 6 },
      },
    },
  },
} as const;

// ---------------------------------------------------------------------------
// Rate limits
// ---------------------------------------------------------------------------

/** Per signed-in person, on routes someone could use to pester people or look up numbers. */
export const perPerson = (max: number, timeWindow: string) => ({
  config: {
    rateLimit: {
      max,
      timeWindow,
      hook: "preHandler" as const,
      keyGenerator: (request: FastifyRequest) => request.identity?.uid ?? request.ip,
    },
  },
});

/** Per address, on public routes. The website calls some of these for all of its visitors. */
export const perAddress = (max: number, timeWindow: string) => ({
  config: { rateLimit: { max, timeWindow } },
});
