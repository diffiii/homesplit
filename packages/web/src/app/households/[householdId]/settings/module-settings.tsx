"use client";

import type { FeatureId } from "@homesplit/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  ListChecksIcon,
  type LucideIcon,
  ReceiptIcon,
  ShoppingCartIcon,
  SparklesIcon,
} from "lucide-react";
import Link from "next/link";
import { type ReactNode, useId } from "react";
import {
  useFeatureEnabled,
  useFreshAiStatus,
  useHousehold,
  useHouseholdId,
  usePermissions,
} from "@/components/shell/household-context";
import { balancesPath } from "@/components/shell/household-nav";
import { Switch } from "@/components/ui/switch";
import { formatAiReset, isAiLimitReached } from "@/lib/ai";
import { isApiRequestError } from "@/lib/api/api-error";
import { api } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/error-message";
import { endpointQuery } from "@/lib/api/queries";

interface Module {
  feature: FeatureId;
  hint: string;
  icon: LucideIcon;
  label: string;
}

const READ_ONLY = "Turning it off makes it read-only and deletes nothing.";

const MODULES: readonly Module[] = [
  {
    feature: "expenses",
    label: "Expenses",
    icon: ReceiptIcon,
    hint: `Split costs, see balances, and settle up. ${READ_ONLY}`,
  },
  {
    feature: "chores",
    label: "Chores",
    icon: ListChecksIcon,
    hint: `Share recurring tasks and see who's next. ${READ_ONLY}`,
  },
  {
    feature: "shopping",
    label: "Shopping",
    icon: ShoppingCartIcon,
    hint: `Keep one shopping list for everyone. ${READ_ONLY}`,
  },
  {
    feature: "ai",
    label: "AI",
    icon: SparklesIcon,
    hint: "Suggest categories, read receipts, and spot the shopping items a receipt bought. Everything it suggests is checked by a member before it's saved.",
  },
];

const TEXT_LINK = "hover:text-foreground underline underline-offset-4";

/** Turn modules on and off; everyone sees the flags, admins change them. */
export function ModuleSettings() {
  const can = usePermissions();
  return (
    <section aria-labelledby="modules-heading" className="flex flex-col gap-3">
      <h2 className="text-base font-medium" id="modules-heading">
        Modules
      </h2>
      <p className="text-muted-foreground text-sm">
        {can.updateFeatures
          ? "Choose what this household uses."
          : "What this household uses. Only admins and owners can change it."}
      </p>
      <ul className="flex flex-col divide-y rounded-xl border">
        {MODULES.map((module) =>
          module.feature === "ai" ? (
            <AiModuleRow
              editable={can.updateFeatures}
              key={module.feature}
              module={module}
            />
          ) : (
            <ModuleRow
              editable={can.updateFeatures}
              key={module.feature}
              module={module}
            />
          )
        )}
      </ul>
    </section>
  );
}

/**
 * The `ai` switch, with what's sent to whom (docs/decisions.md, "AI
 * provider"), today's usage while it's on, and why it can't be turned on
 * while the server has no AI provider.
 */
function AiModuleRow({
  module,
  editable,
}: {
  editable: boolean;
  module: Module;
}) {
  const { features } = useHousehold();
  const ai = useFreshAiStatus();
  let status: ReactNode = null;
  if (!ai.available) {
    status = features.ai
      ? "AI isn't set up on this HomeSplit server, so AI features are hidden until it is."
      : "AI isn't set up on this HomeSplit server, so it can't be turned on.";
  } else if (features.ai && isAiLimitReached(ai)) {
    status = `All ${ai.dailyRequestLimit} of today's AI requests are used. More are available ${formatAiReset(ai.resetsAt)}; until then, fill things in by hand.`;
  } else if (features.ai) {
    status = `${ai.requestsToday} of ${ai.dailyRequestLimit} AI requests used today. The count starts again ${formatAiReset(ai.resetsAt)}.`;
  }
  return (
    <ModuleRow canTurnOn={ai.available} editable={editable} module={module}>
      <p className="text-muted-foreground text-sm">
        While it's on, HomeSplit sends Anthropic, the company that makes the
        Claude models, only what each task needs: receipt photos, expense names,
        descriptions, and files, and category and shopping-item names. It never
        sends names, email addresses, or IDs, and Anthropic doesn't train on it.
        Turning AI off stops all of it.{" "}
        <Link className={TEXT_LINK} href="/privacy#ai-heading">
          How AI uses your data
        </Link>
      </p>
      {status ? (
        <p className="text-muted-foreground text-sm">{status}</p>
      ) : null}
    </ModuleRow>
  );
}

function ModuleRow({
  module: { feature, label, icon: Icon, hint },
  editable,
  canTurnOn = true,
  children,
}: {
  /** False keeps an off switch off; one that's on can still be turned off. */
  canTurnOn?: boolean;
  /** More about the module, under the hint. */
  children?: ReactNode;
  editable: boolean;
  module: Module;
}) {
  const householdId = useHouseholdId();
  const enabled = useFeatureEnabled(feature);
  const queryClient = useQueryClient();
  const id = useId();
  const update = useMutation({
    mutationFn: (next: boolean) =>
      api("updateHouseholdFeatures", {
        params: { householdId },
        body: { [feature]: next },
      }),
    // The shell reads this query, so the nav and every module screen follow at once.
    onSuccess: (features) =>
      queryClient.setQueryData(
        endpointQuery("getHouseholdFeatures", { params: { householdId } })
          .queryKey,
        features
      ),
  });
  // Show where the switch is going while the request runs; a failure puts it back.
  const checked = update.isPending ? update.variables : enabled;

  return (
    <li className="flex flex-col gap-2 px-4 py-3">
      <div className="flex items-start gap-3">
        <Icon aria-hidden className="text-muted-foreground mt-0.5 size-5" />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-sm font-medium" id={`${id}-label`}>
            {label}
          </span>
          <p className="text-muted-foreground text-sm" id={`${id}-hint`}>
            {hint}
          </p>
          {children ? (
            <div className="flex flex-col gap-2" id={`${id}-details`}>
              {children}
            </div>
          ) : null}
        </div>
        <span aria-hidden className="text-muted-foreground text-sm">
          {checked ? "On" : "Off"}
        </span>
        <Switch
          aria-describedby={
            children ? `${id}-hint ${id}-details` : `${id}-hint`
          }
          aria-labelledby={`${id}-label`}
          checked={checked}
          disabled={!(editable && (checked || canTurnOn)) || update.isPending}
          onCheckedChange={(next) => update.mutate(next)}
        />
      </div>
      {update.isError ? (
        <p className="text-destructive text-sm" role="alert">
          {isApiRequestError(update.error) &&
          update.error.code === "HOUSEHOLD_HAS_UNSETTLED_BALANCES" ? (
            <>
              Expenses stay on while anyone owes or is owed money, so everyone
              can still settle up.{" "}
              <Link className={TEXT_LINK} href={balancesPath(householdId)}>
                Settle the balances first
              </Link>
              .
            </>
          ) : (
            errorMessage(update.error)
          )}
        </p>
      ) : null}
    </li>
  );
}
