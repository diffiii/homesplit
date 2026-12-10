import { AiLimitDetails, type AiStatus } from "@homesplit/contracts";
import type { QueryClient } from "@tanstack/react-query";
import { isApiRequestError } from "./api/api-error";
import { endpointQuery } from "./api/queries";
import { parseIsoDate, toIsoDate } from "./dates";

/** Whether the server can serve AI, and the household's usage today. */
export const aiStatusQuery = (householdId: string) =>
  endpointQuery("getAiStatus", { params: { householdId } });

/** Asks again for the AI status, and for the flags, after an AI request failed because of them. */
export function refreshAiStatus(
  queryClient: QueryClient,
  householdId: string
): void {
  queryClient.invalidateQueries({
    queryKey: aiStatusQuery(householdId).queryKey,
  });
  queryClient.invalidateQueries({
    queryKey: endpointQuery("getHouseholdFeatures", { params: { householdId } })
      .queryKey,
  });
}

/** Whether the household has used every AI request it may make until `resetsAt`. */
export function isAiLimitReached(
  { requestsToday, dailyRequestLimit, resetsAt }: AiStatus,
  now = new Date()
): boolean {
  return (
    requestsToday >= dailyRequestLimit && now.getTime() < Date.parse(resetsAt)
  );
}

const timeFormat = new Intl.DateTimeFormat("en", { timeStyle: "short" });

/**
 * When AI requests can be made again, as the end of a sentence: `at 1:00 AM`
 * or `tomorrow at 1:00 AM` in the user's time zone. The limit runs per UTC
 * day, so it starts again at most a day away.
 */
export function formatAiReset(resetsAt: string, now = new Date()): string {
  const reset = new Date(resetsAt);
  const time = timeFormat.format(reset);
  const today = parseIsoDate(toIsoDate(now)).getTime();
  return parseIsoDate(toIsoDate(reset)).getTime() > today
    ? `tomorrow at ${time}`
    : `at ${time}`;
}

/** The household has used up today's AI requests: why, and when they come back. */
export function aiLimitMessage(resetsAt: string | null): string {
  const used = "The household has used all of today's AI requests.";
  return resetsAt
    ? `${used} More are available ${formatAiReset(resetsAt)}.`
    : `${used} More are available tomorrow.`;
}

/** `resetsAt` from an `AI_LIMIT_EXCEEDED` answer, or `null` when it's missing. */
export function aiLimitResetsAt(error: unknown): string | null {
  if (!isApiRequestError(error)) {
    return null;
  }
  const details = AiLimitDetails.safeParse(error.details);
  return details.success ? details.data.resetsAt : null;
}

/**
 * Whether a failed request means the AI status is out of date: the limit ran
 * out, the server has no provider, or `ai` was turned off.
 */
export function isAiStatusError(error: unknown): boolean {
  if (!isApiRequestError(error)) {
    return false;
  }
  if (error.code === "MODULE_DISABLED") {
    return isAiModuleError(error);
  }
  return error.code === "AI_LIMIT_EXCEEDED" || error.code === "AI_UNAVAILABLE";
}

/** `MODULE_DISABLED` for the `ai` module rather than the route's own. */
export function isAiModuleError(error: unknown): boolean {
  return (
    isApiRequestError(error) &&
    error.code === "MODULE_DISABLED" &&
    typeof error.details === "object" &&
    error.details !== null &&
    (error.details as { module?: unknown }).module === "ai"
  );
}
