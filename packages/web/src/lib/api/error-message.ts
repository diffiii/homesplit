import { aiLimitMessage, aiLimitResetsAt, isAiModuleError } from "../ai";
import { isApiRequestError, NO_STATUS } from "./api-error";

/** The AI layer's failures, apart from the limit, which says when it ends. */
const AI_MESSAGES: Record<string, string> = {
  AI_UNAVAILABLE: "AI isn't available right now.",
  AI_TIMEOUT: "The AI took too long to answer. Try again.",
  AI_PROVIDER_ERROR: "The AI provider couldn't answer. Try again.",
  AI_INVALID_OUTPUT: "The AI's answer couldn't be used. Try again.",
};

const GENERIC_MESSAGE = "Something went wrong. Try again.";

/**
 * A sentence to show the user for a failed request. `ApiRequestError.message`
 * is for developers, so this goes by status and code instead. Screens that
 * know better, such as a 409 with its own explanation, say so themselves.
 */
export function errorMessage(error: unknown): string {
  if (!isApiRequestError(error)) {
    return GENERIC_MESSAGE;
  }
  if (error.status === NO_STATUS) {
    return "Couldn't reach HomeSplit. Check your connection and try again.";
  }
  if (isAiModuleError(error)) {
    return "AI is turned off for this household. An admin can turn it on in settings.";
  }
  if (error.code === "AI_LIMIT_EXCEEDED") {
    return aiLimitMessage(aiLimitResetsAt(error));
  }
  const ai = AI_MESSAGES[error.code];
  if (ai) {
    return ai;
  }
  if (error.code === "MODULE_DISABLED") {
    return "This module is turned off for the household. An admin can turn it back on in settings.";
  }
  switch (error.status) {
    case 400:
      return "Some of the details aren't valid. Check them and try again.";
    case 403:
      return "You don't have permission to do that.";
    case 404:
      return "This doesn't exist anymore, or you don't have access to it.";
    case 429:
      return "Too many requests. Wait a moment and try again.";
    default:
      return GENERIC_MESSAGE;
  }
}
