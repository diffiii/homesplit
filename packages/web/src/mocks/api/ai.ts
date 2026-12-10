import type { AiErrorCode, AiStatus } from "@homesplit/contracts";
import type { MockDb, MockHousehold } from "../db";
import { MockApiError } from "../errors";
import type { MockRoutes } from "../routes";

const utcDay = (now: Date) => now.toISOString().slice(0, 10);

const nextUtcDay = (now: Date) =>
  new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)
  ).toISOString();

function usageToday(db: MockDb, householdId: string) {
  const day = utcDay(new Date());
  return db.state.ai.usage.find(
    (row) => row.householdId === householdId && row.day === day
  );
}

/** Like `AiService.status`. */
export function aiStatus(db: MockDb, householdId: string): AiStatus {
  return {
    available: db.state.ai.available,
    dailyRequestLimit: db.state.ai.dailyRequestLimit,
    requestsToday: usageToday(db, householdId)?.requests ?? 0,
    resetsAt: nextUtcDay(new Date()),
  };
}

/** Like `AiService.assertAvailable`: 403 while `ai` is off, 503 while it isn't configured. */
export function assertAiAvailable(db: MockDb, household: MockHousehold): void {
  if (!household.features.ai) {
    throw new MockApiError(
      403,
      "MODULE_DISABLED",
      "The ai module is disabled",
      { module: "ai" }
    );
  }
  if (!db.state.ai.available) {
    throw new MockApiError(503, "AI_UNAVAILABLE", "AI is not configured");
  }
}

/** Like `AiService.generate` before the provider call: the checks above, then one request off the daily limit (429). */
export function consumeAiRequest(db: MockDb, household: MockHousehold): void {
  assertAiAvailable(db, household);
  const { dailyRequestLimit: limit, usage } = db.state.ai;
  const today = usageToday(db, household.id);
  if ((today?.requests ?? 0) >= limit) {
    throw new MockApiError(
      429,
      "AI_LIMIT_EXCEEDED",
      "Daily AI request limit reached",
      { limit, resetsAt: nextUtcDay(new Date()) }
    );
  }
  if (today) {
    today.requests += 1;
  } else {
    usage.push({
      householdId: household.id,
      day: utcDay(new Date()),
      requests: 1,
    });
  }
}

/** `consumeAiRequest` for background work, which stores the failure's code instead of answering with it. */
export function tryAiRequest(
  db: MockDb,
  household: MockHousehold
): AiErrorCode | null {
  try {
    consumeAiRequest(db, household);
    return null;
  } catch (error) {
    if (error instanceof MockApiError) {
      return error.body.code as AiErrorCode;
    }
    throw error;
  }
}

/** Uses up the rest of today's requests, for trying the limit by hand. */
export function exhaustAiRequests(db: MockDb, householdId: string): void {
  const today = usageToday(db, householdId);
  if (today) {
    today.requests = db.state.ai.dailyRequestLimit;
  } else {
    db.state.ai.usage.push({
      householdId,
      day: utcDay(new Date()),
      requests: db.state.ai.dailyRequestLimit,
    });
  }
}

export const aiRoutes: MockRoutes = {
  getAiStatus: {
    resolve: ({ db, household }) => aiStatus(db, household.id),
  },
};
