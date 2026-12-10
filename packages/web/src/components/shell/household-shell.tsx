"use client";

import type { AiStatus } from "@homesplit/contracts";
import { matchQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { cn } from "cn";
import { UsersIcon } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { type ReactNode, useEffect, useMemo } from "react";
import { ErrorState } from "@/components/error-state";
import { ListSkeleton } from "@/components/list-skeleton";
import { ThemeMenu } from "@/components/theme-menu";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
} from "@/components/ui/sidebar";
import { useRequiredSession } from "@/hooks/use-required-session";
import { aiStatusQuery, isAiStatusError, refreshAiStatus } from "@/lib/ai";
import { isApiRequestError } from "@/lib/api/api-error";
import { pendingSettlementsQuery } from "@/lib/api/expense-queries";
import {
  describeRequestCount,
  useIncomingFriendRequestCount,
} from "@/lib/api/friend-queries";
import {
  householdQueries,
  isHouseholdNotFound,
} from "@/lib/api/household-queries";
import { endpointQuery } from "@/lib/api/queries";
import { queryKeys } from "@/lib/api/query-keys";
import { FRIENDS_PATH } from "@/lib/api/session";
import { rememberHousehold } from "@/lib/last-household";
import { permissionsFor, strongestRole } from "@/lib/permissions";
import { HouseholdContext, type HouseholdData } from "./household-context";
import { HOUSEHOLD_NAV, householdPath, isActive } from "./household-nav";
import { HouseholdNotFound } from "./household-not-found";
import { HouseholdSwitcher } from "./household-switcher";
import { UserMenu } from "./user-menu";

interface HouseholdShellProps {
  children: ReactNode;
  householdId: string;
}

/** What the shell assumes when the AI status can't be loaded: AI hidden, nothing used. */
const AI_UNKNOWN: AiStatus = {
  available: false,
  dailyRequestLimit: 1,
  requestsToday: 0,
  resetsAt: new Date(0).toISOString(),
};

const featuresQuery = (householdId: string) =>
  endpointQuery("getHouseholdFeatures", { params: { householdId } });

type HouseholdState =
  | { status: "ready"; data: HouseholdData }
  | { status: "pending" }
  | { status: "not-found" }
  | {
      status: "error";
      error: unknown;
      retry: () => unknown;
      retrying: boolean;
    };

/**
 * The household, its members, its module flags, and the caller's role,
 * loaded once for every page under it. A refetch that fails keeps the data
 * shown, unless it says the caller isn't a member anymore.
 */
function useHouseholdState(householdId: string): HouseholdState {
  const session = useRequiredSession();
  const household = useQuery(householdQueries.get(householdId));
  const features = useQuery(featuresQuery(householdId));
  const ai = useQuery(aiStatusQuery(householdId));
  // AI is optional: a failed status hides AI features rather than the household.
  // A refetch after a failure is `pending` again, so count any failure so far.
  const aiSettled = ai.data !== undefined || ai.errorUpdateCount > 0;
  const userId = session.data?.user.id;
  const member = household.data?.members.find(
    (candidate) => candidate.userId === userId
  );
  const role = member ? strongestRole(member.role) : null;

  const data = useMemo<HouseholdData | null>(
    () =>
      household.data && features.data && aiSettled && userId && role
        ? {
            household: household.data,
            members: household.data.members,
            features: features.data,
            ai: ai.data ?? AI_UNKNOWN,
            userId,
            role,
          }
        : null,
    [household.data, features.data, ai.data, aiSettled, userId, role]
  );

  if (
    isHouseholdNotFound(household.error) ||
    isHouseholdNotFound(features.error) ||
    (household.data && userId && !role)
  ) {
    return { status: "not-found" };
  }
  if (data) {
    return { status: "ready", data };
  }
  if (session.error) {
    return {
      status: "error",
      error: session.error,
      retry: session.refetch,
      retrying: session.isRefetching,
    };
  }
  const failed = [household, features].find(
    (query) => query.isError && query.data === undefined
  );
  if (failed) {
    return {
      status: "error",
      error: failed.error,
      retry: failed.refetch,
      retrying: failed.isRefetching,
    };
  }
  return { status: "pending" };
}

/**
 * Check the membership again whenever a request for this household answers
 * 404, as every household route does once the caller has left or been
 * removed, so the not-found page replaces the shell. Likewise, check the AI
 * status and flags again when an AI request finds the limit used up, no
 * provider, or `ai` turned off, so AI features hide or explain themselves.
 */
function useRecheckOnErrors(householdId: string): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    const scope = { queryKey: queryKeys.household(householdId) };
    const recheck = (error: unknown) => {
      if (isApiRequestError(error) && error.status === 404) {
        queryClient.invalidateQueries({
          queryKey: householdQueries.get(householdId).queryKey,
        });
      }
      if (isAiStatusError(error)) {
        refreshAiStatus(queryClient, householdId);
      }
    };
    const stopQueries = queryClient.getQueryCache().subscribe((event) => {
      if (
        event.type === "updated" &&
        event.action.type === "error" &&
        matchQuery(scope, event.query)
      ) {
        recheck(event.action.error);
      }
    });
    const stopMutations = queryClient.getMutationCache().subscribe((event) => {
      if (event.type === "updated" && event.action.type === "error") {
        recheck(event.action.error);
      }
    });
    return () => {
      stopQueries();
      stopMutations();
    };
  }, [householdId, queryClient]);
}

/**
 * Frame of every `/households/:householdId/...` page: a sidebar from `md` up,
 * and a top bar with bottom navigation on phones. Pages render once the
 * household has loaded, and read it from `useHousehold`.
 */
export function HouseholdShell({ householdId, children }: HouseholdShellProps) {
  const state = useHouseholdState(householdId);
  const waiting = useWaitingPaymentCount(
    householdId,
    state.status === "ready" ? state.data : null
  );
  useRecheckOnErrors(householdId);
  const ready = state.status === "ready";

  // Signing in opens this household again next time.
  useEffect(() => {
    if (ready) {
      rememberHousehold(householdId);
    }
  }, [householdId, ready]);

  if (state.status === "not-found") {
    return <HouseholdNotFound />;
  }

  return (
    <SidebarProvider>
      <a
        className="bg-background focus:ring-ring/50 sr-only z-50 rounded-md px-3 py-2 focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:ring-3"
        href="#main"
      >
        Skip to content
      </a>
      <DesktopSidebar householdId={householdId} waiting={waiting} />
      <div className="flex min-h-svh min-w-0 flex-1 flex-col">
        <MobileTopBar householdId={householdId} />
        <main
          className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-6 px-4 pt-6 pb-[calc(5rem+env(safe-area-inset-bottom))] md:px-8 md:pb-10"
          id="main"
          tabIndex={-1}
        >
          {state.status === "ready" ? (
            <HouseholdContext value={state.data}>{children}</HouseholdContext>
          ) : null}
          {state.status === "pending" ? (
            <ListSkeleton label="Loading household" rows={3} />
          ) : null}
          {state.status === "error" ? (
            <ErrorState
              error={state.error}
              onRetry={state.retry}
              retrying={state.retrying}
              title="Couldn't load this household"
            />
          ) : null}
        </main>
      </div>
      <BottomNav householdId={householdId} waiting={waiting} />
    </SidebarProvider>
  );
}

/** How many pending payments the Expenses item counts; the shell renders above `useWaitingPayments`'s context. */
function useWaitingPaymentCount(
  householdId: string,
  data: HouseholdData | null
): number {
  const enabled = data?.features.expenses === true;
  const pending = useQuery({
    ...pendingSettlementsQuery(householdId),
    enabled,
  });
  if (!(data && enabled && pending.data)) {
    return 0;
  }
  const can = permissionsFor(
    { userId: data.userId, role: data.role },
    data.members
  );
  return pending.data.items.filter(can.awaitsConfirmation).length;
}

/** Modules turned off for the household; their sections stay reachable but read-only. */
function useDisabledFeatures(householdId: string): ReadonlySet<string> {
  const { data } = useQuery(featuresQuery(householdId));
  return new Set(
    Object.entries(data ?? {})
      .filter(([, enabled]) => !enabled)
      .map(([feature]) => feature)
  );
}

function DesktopSidebar({
  householdId,
  waiting,
}: {
  householdId: string;
  waiting: number;
}) {
  const pathname = usePathname();
  const disabled = useDisabledFeatures(householdId);
  const requests = useIncomingFriendRequestCount();
  return (
    <Sidebar
      className="sticky top-0 hidden h-svh border-r md:flex"
      collapsible="none"
    >
      <SidebarHeader>
        <HouseholdSwitcher householdId={householdId} />
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup>
          <SidebarGroupContent>
            <nav aria-label="Household">
              <SidebarMenu>
                {HOUSEHOLD_NAV.map(
                  ({ segment, label, icon: Icon, feature }) => {
                    const active = isActive(pathname, householdId, segment);
                    return (
                      <SidebarMenuItem key={segment}>
                        <SidebarMenuButton
                          aria-current={active ? "page" : undefined}
                          isActive={active}
                          render={
                            <Link href={householdPath(householdId, segment)} />
                          }
                        >
                          <Icon aria-hidden />
                          <span>{label}</span>
                          {feature === "expenses" && waiting > 0 ? (
                            <span className="sr-only">
                              , {waiting} to confirm
                            </span>
                          ) : null}
                        </SidebarMenuButton>
                        {feature && disabled.has(feature) ? (
                          <SidebarMenuBadge>Off</SidebarMenuBadge>
                        ) : null}
                        {feature === "expenses" && waiting > 0 ? (
                          <SidebarMenuBadge aria-hidden>
                            {waiting}
                          </SidebarMenuBadge>
                        ) : null}
                      </SidebarMenuItem>
                    );
                  }
                )}
              </SidebarMenu>
            </nav>
          </SidebarGroupContent>
        </SidebarGroup>
        <SidebarGroup>
          <SidebarGroupContent>
            <nav aria-label="You">
              <SidebarMenu>
                <SidebarMenuItem>
                  <SidebarMenuButton
                    aria-current={
                      pathname === FRIENDS_PATH ? "page" : undefined
                    }
                    isActive={pathname === FRIENDS_PATH}
                    render={<Link href={FRIENDS_PATH} />}
                  >
                    <UsersIcon aria-hidden />
                    <span>Friends</span>
                    {requests > 0 ? (
                      <span className="sr-only">
                        , {describeRequestCount(requests)}
                      </span>
                    ) : null}
                  </SidebarMenuButton>
                  {requests > 0 ? (
                    <SidebarMenuBadge aria-hidden>{requests}</SidebarMenuBadge>
                  ) : null}
                </SidebarMenuItem>
              </SidebarMenu>
            </nav>
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter className="flex-row items-center justify-between">
        <UserMenu showName />
        <ThemeMenu />
      </SidebarFooter>
    </Sidebar>
  );
}

function MobileTopBar({ householdId }: { householdId: string }) {
  return (
    <header className="bg-background/95 sticky top-0 z-30 flex h-14 items-center gap-2 border-b px-2 backdrop-blur md:hidden">
      <div className="min-w-0 flex-1">
        <HouseholdSwitcher householdId={householdId} />
      </div>
      <ThemeMenu />
      <UserMenu />
    </header>
  );
}

function BottomNav({
  householdId,
  waiting,
}: {
  householdId: string;
  waiting: number;
}) {
  const pathname = usePathname();
  const disabled = useDisabledFeatures(householdId);
  return (
    <nav
      aria-label="Household"
      className="bg-background/95 fixed inset-x-0 bottom-0 z-40 border-t pb-[env(safe-area-inset-bottom)] backdrop-blur md:hidden"
    >
      <ul className="grid grid-cols-5">
        {HOUSEHOLD_NAV.map(({ segment, label, icon: Icon, feature }) => {
          const active = isActive(pathname, householdId, segment);
          const off = feature !== undefined && disabled.has(feature);
          return (
            <li key={segment}>
              <Link
                aria-current={active ? "page" : undefined}
                className={cn(
                  "text-muted-foreground focus-visible:ring-ring/50 flex h-16 flex-col items-center justify-center gap-1 text-xs font-medium outline-none focus-visible:ring-3",
                  active && "text-primary"
                )}
                href={householdPath(householdId, segment)}
              >
                <span className="relative">
                  <Icon
                    aria-hidden
                    className={cn("size-5", off && "opacity-50")}
                  />
                  {feature === "expenses" && waiting > 0 ? (
                    <span
                      aria-hidden
                      className="bg-primary text-primary-foreground absolute -top-1.5 left-3.5 h-4 min-w-4 rounded-full px-1 text-center text-[0.625rem] leading-4 tabular-nums"
                    >
                      {waiting}
                    </span>
                  ) : null}
                </span>
                {label}
                {off ? <span className="sr-only">(turned off)</span> : null}
                {feature === "expenses" && waiting > 0 ? (
                  <span className="sr-only">, {waiting} to confirm</span>
                ) : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
