import { z } from "zod";
import { IsoDateTime } from "./datetime";

/**
 * The error codes the backend's AI layer answers with: `ai` turned off, no
 * provider configured, the daily limit, the provider's own failures, and a
 * file the vision model can't be sent. Features that store an AI failure,
 * such as receipts, build their codes from this list.
 */
export const AI_ERROR_CODES = [
  "MODULE_DISABLED",
  "AI_UNAVAILABLE",
  "AI_LIMIT_EXCEEDED",
  "AI_TIMEOUT",
  "AI_PROVIDER_ERROR",
  "AI_INVALID_OUTPUT",
  "UNSUPPORTED_FILE_TYPE",
] as const;

export const AiErrorCode = z.enum(AI_ERROR_CODES);
export type AiErrorCode = z.infer<typeof AiErrorCode>;

/** `details` of `AI_LIMIT_EXCEEDED`: the daily limit and when the next UTC day starts. */
export const AiLimitDetails = z.object({
  limit: z.number().int().positive(),
  resetsAt: IsoDateTime,
});
export type AiLimitDetails = z.infer<typeof AiLimitDetails>;
