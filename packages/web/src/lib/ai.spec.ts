import type { AiStatus } from "@homesplit/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  aiLimitMessage,
  formatAiReset,
  isAiLimitReached,
  isAiStatusError,
} from "./ai";
import { ApiRequestError } from "./api/api-error";
import { errorMessage } from "./api/error-message";

const NOW = new Date(2026, 2, 14, 18, 30);
const LATER_TODAY = new Date(2026, 2, 14, 23, 0).toISOString();
const TOMORROW = new Date(2026, 2, 15, 1, 0).toISOString();

const status = (overrides: Partial<AiStatus> = {}): AiStatus => ({
  available: true,
  dailyRequestLimit: 50,
  requestsToday: 12,
  resetsAt: TOMORROW,
  ...overrides,
});

const apiError = (httpStatus: number, code: string, details?: unknown) =>
  new ApiRequestError("api", httpStatus, { code, message: code, details });

describe("isAiLimitReached", () => {
  it("is reached once every request is used, until the day resets", () => {
    expect(isAiLimitReached(status(), NOW)).toBe(false);
    expect(isAiLimitReached(status({ requestsToday: 50 }), NOW)).toBe(true);
    expect(
      isAiLimitReached(
        status({ requestsToday: 50 }),
        new Date(Date.parse(TOMORROW) + 1)
      )
    ).toBe(false);
  });
});

describe("formatAiReset", () => {
  it("names the day only when it's tomorrow", () => {
    expect(formatAiReset(LATER_TODAY, NOW)).toBe("at 11:00 PM");
    expect(formatAiReset(TOMORROW, NOW)).toBe("tomorrow at 1:00 AM");
  });
});

describe("AI errors", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("says when the daily limit ends", () => {
    vi.useFakeTimers({ now: NOW });
    const error = apiError(429, "AI_LIMIT_EXCEEDED", {
      limit: 50,
      resetsAt: TOMORROW,
    });

    expect(errorMessage(error)).toBe(
      "The household has used all of today's AI requests. More are available tomorrow at 1:00 AM."
    );
    expect(aiLimitMessage(null)).toBe(
      "The household has used all of today's AI requests. More are available tomorrow."
    );
  });

  it("tells the AI module apart from the route's own", () => {
    const ai = apiError(403, "MODULE_DISABLED", { module: "ai" });
    const shopping = apiError(403, "MODULE_DISABLED", { module: "shopping" });

    expect(errorMessage(ai)).toBe(
      "AI is turned off for this household. An admin can turn it on in settings."
    );
    expect(isAiStatusError(ai)).toBe(true);
    expect(isAiStatusError(shopping)).toBe(false);
    expect(errorMessage(shopping)).toBe(
      "This module is turned off for the household. An admin can turn it back on in settings."
    );
  });

  it("refreshes the status after the limit or a missing provider, not after a timeout", () => {
    expect(isAiStatusError(apiError(429, "AI_LIMIT_EXCEEDED"))).toBe(true);
    expect(isAiStatusError(apiError(503, "AI_UNAVAILABLE"))).toBe(true);
    expect(isAiStatusError(apiError(504, "AI_TIMEOUT"))).toBe(false);
    expect(errorMessage(apiError(504, "AI_TIMEOUT"))).toBe(
      "The AI took too long to answer. Try again."
    );
  });
});
