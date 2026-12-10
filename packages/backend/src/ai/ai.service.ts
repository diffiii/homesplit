import type { AiStatus } from "@homesplit/contracts";
import { Inject, Injectable } from "@nestjs/common";
import { and, eq, sql } from "drizzle-orm";
import type { z } from "zod";
import { db } from "@/db";
import { aiUsage, householdFeatures } from "@/db/schema";
import { moduleDisabled } from "@/http/app-error";
import { aiConfig } from "./ai.config";
import { AiClient, type AiRequest, aiError } from "./ai-client";

@Injectable()
export class AiService {
  private readonly client: AiClient | null;

  constructor(@Inject(AiClient) client: AiClient | null) {
    this.client = client;
  }

  /** Call it after the route's own validation, so a bad request never uses the quota. */
  async generate<T extends z.ZodType>(
    householdId: string,
    request: AiRequest<T>
  ): Promise<z.output<T>> {
    const client = await this.availableClient(householdId);
    await consumeRequest(householdId, aiConfig.dailyRequestLimit);
    return client.generate(request);
  }

  /**
   * Fails as `generate` would before it calls the provider, without using the
   * quota: for a route that can sometimes answer without calling it.
   */
  async assertAvailable(householdId: string): Promise<void> {
    await this.availableClient(householdId);
  }

  /**
   * Whether AI is configured and how much of today's limit the household has
   * used. Reads only; the `ai` flag is in `household_features`, apart from this.
   */
  async status(householdId: string): Promise<AiStatus> {
    const now = new Date();
    const [row] = await db
      .select({ requests: aiUsage.requests })
      .from(aiUsage)
      .where(
        and(
          eq(aiUsage.organizationId, householdId),
          eq(aiUsage.day, utcDay(now))
        )
      )
      .limit(1);
    return {
      available: this.client !== null,
      dailyRequestLimit: aiConfig.dailyRequestLimit,
      requestsToday: row?.requests ?? 0,
      resetsAt: nextUtcDay(now).toISOString(),
    };
  }

  private async availableClient(householdId: string): Promise<AiClient> {
    await assertAiEnabled(householdId);
    if (!this.client) {
      throw aiError(503, "AI_UNAVAILABLE", "AI is not configured");
    }
    return this.client;
  }
}

/** Checked here rather than in the guard, so `GET` routes can't send data while `ai` is off. */
async function assertAiEnabled(householdId: string): Promise<void> {
  const [row] = await db
    .select({ aiEnabled: householdFeatures.aiEnabled })
    .from(householdFeatures)
    .where(eq(householdFeatures.organizationId, householdId))
    .limit(1);
  if (!row) {
    throw new Error(
      `Missing household_features row for organization ${householdId}`
    );
  }
  if (!row.aiEnabled) {
    throw moduleDisabled("ai");
  }
}

/** A single upsert, so concurrent requests can't overshoot the limit. */
async function consumeRequest(
  householdId: string,
  limit: number
): Promise<void> {
  const now = new Date();
  const rows = await db
    .insert(aiUsage)
    .values({
      organizationId: householdId,
      day: utcDay(now),
      requests: 1,
    })
    .onConflictDoUpdate({
      target: [aiUsage.organizationId, aiUsage.day],
      set: { requests: sql`${aiUsage.requests} + 1` },
      setWhere: sql`${aiUsage.requests} < ${limit}`,
    })
    .returning({ requests: aiUsage.requests });
  if (rows.length === 0) {
    throw aiError(429, "AI_LIMIT_EXCEEDED", "Daily AI request limit reached", {
      limit,
      resetsAt: nextUtcDay(now).toISOString(),
    });
  }
}

/** The `ai_usage.day` a request at `now` counts towards. */
const utcDay = (now: Date): string => now.toISOString().slice(0, 10);

/** When the limit starts again: the next UTC midnight. */
const nextUtcDay = (now: Date): Date =>
  new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)
  );
