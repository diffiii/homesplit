"use client";

import {
  MAX_RECEIPT_PURCHASES,
  type PurchaseReceiptShoppingItemsResponse,
  type Receipt,
  type ReceiptShoppingMatch,
  type UnpurchasedShoppingItem,
} from "@homesplit/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { cn } from "cn";
import {
  ArrowLeftIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  ShoppingCartIcon,
  SparklesIcon,
} from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { type ReactNode, useId, useState } from "react";
import { EmptyState } from "@/components/empty-state";
import { ListSkeleton } from "@/components/list-skeleton";
import { ModuleDisabledAlert } from "@/components/module-disabled-alert";
import { PageHeader } from "@/components/page-header";
import { QueryState } from "@/components/query-state";
import {
  useFeatureEnabled,
  useFreshAiStatus,
  useHousehold,
  useHouseholdId,
} from "@/components/shell/household-context";
import { householdPath, receiptPath } from "@/components/shell/household-nav";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Spinner } from "@/components/ui/spinner";
import { formatAiReset, isAiLimitReached } from "@/lib/ai";
import { api } from "@/lib/api/client";
import { errorMessage } from "@/lib/api/error-message";
import { invalidate } from "@/lib/api/queries";
import { queryKeys } from "@/lib/api/query-keys";
import { receiptQuery } from "@/lib/api/receipt-queries";
import { shoppingListQuery } from "@/lib/api/shopping-queries";
import {
  CONFIDENCE_LABELS,
  eligibleItems,
  eligibleMatches,
  preselected,
  SKIP_REASONS,
  unmatchedItems,
} from "@/lib/receipt-shopping";
import { receiptTitle } from "@/lib/receipts";
import { formatQuantity } from "@/lib/shopping";

/**
 * The model's suggestions for one receipt. Asked once per visit and never
 * again in the background, since each ask uses one of the household's AI
 * requests.
 */
function matchesQuery(householdId: string, receiptId: string) {
  return {
    queryKey: [
      ...queryKeys.household(householdId),
      "receiptShoppingMatches",
      receiptId,
    ],
    queryFn: () =>
      api("suggestReceiptShoppingMatches", {
        params: { householdId, receiptId },
      }),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
    refetchOnWindowFocus: false,
  };
}

/**
 * After a receipt is added as an expense: ticks off what it bought on the
 * shopping list in one step, from the model's suggestions and by hand.
 */
export function ReceiptShoppingScreen() {
  const householdId = useHouseholdId();
  const { receiptId } = useParams<{ receiptId: string }>();
  const query = useQuery(receiptQuery(householdId, receiptId));
  return (
    <>
      <Link
        className={cn(
          buttonVariants({ variant: "ghost", size: "sm" }),
          "self-start"
        )}
        href={receiptPath(householdId, receiptId)}
      >
        <ArrowLeftIcon aria-hidden data-icon="inline-start" />
        Receipt
      </Link>
      <QueryState
        errorTitle="Couldn't load the receipt"
        query={query}
        skeleton={<ListSkeleton label="Loading the receipt" rows={3} />}
      >
        {(receipt) => (
          <>
            <PageHeader
              description={`What ${receiptTitle(receipt)} bought from the shopping list, marked bought in one step.`}
              title="Tick off shopping items"
            />
            <ShoppingReview receipt={receipt} />
          </>
        )}
      </QueryState>
    </>
  );
}

function ShoppingReview({ receipt }: { receipt: Receipt }) {
  const enabled = useFeatureEnabled("shopping");
  if (!enabled) {
    return <ModuleDisabledAlert module="Shopping lists" />;
  }
  if (receipt.status !== "confirmed" || receipt.confirmedAt === null) {
    return (
      <Alert>
        <CircleAlertIcon aria-hidden />
        <AlertTitle>Add the receipt as an expense first</AlertTitle>
        <AlertDescription>
          Shopping items are ticked off once the receipt is an expense, as
          bought by whoever paid.
        </AlertDescription>
      </Alert>
    );
  }
  return <ReviewForm confirmedAt={receipt.confirmedAt} receipt={receipt} />;
}

function ReviewForm({
  receipt,
  confirmedAt,
}: {
  confirmedAt: string;
  receipt: Receipt;
}) {
  const householdId = useHouseholdId();
  const { features } = useHousehold();
  const status = useFreshAiStatus();
  // Without AI, or without requests left today, the list is picked by hand.
  const ai = features.ai && status.available && !isAiLimitReached(status);
  const list = useQuery(shoppingListQuery(householdId, { poll: false }));
  const [done, setDone] = useState<Purchase | null>(null);
  // Off once the purchase is done, so dropping the suggestions doesn't ask again.
  const suggestions = useQuery({
    ...matchesQuery(householdId, receipt.id),
    enabled: ai && done === null,
  });
  let noSuggestions = "AI is off, so there are no suggestions.";
  if (!status.available) {
    noSuggestions =
      "AI isn't set up on this server, so there are no suggestions.";
  } else if (features.ai) {
    noSuggestions = `The household has used all of today's AI requests, so there are no suggestions. More are available ${formatAiReset(status.resetsAt)}.`;
  }

  return (
    <QueryState
      errorTitle="Couldn't load the shopping list"
      query={list}
      skeleton={<ListSkeleton label="Loading the shopping list" rows={4} />}
    >
      {(items) => {
        if (done) {
          return <PurchaseResult purchase={done} />;
        }
        const eligible = eligibleItems(items, confirmedAt);
        if (eligible.length === 0) {
          return (
            <EmptyState
              description="The shopping list had nothing left to buy when this receipt was added."
              icon={ShoppingCartIcon}
              title="Nothing to tick off"
            />
          );
        }
        return (
          <Picker
            eligible={eligible}
            matches={eligibleMatches(suggestions.data?.matches ?? [], eligible)}
            noSuggestions={noSuggestions}
            onPurchased={setDone}
            receipt={receipt}
            suggestions={ai ? suggestions : null}
          />
        );
      }}
    </QueryState>
  );
}

/** The bulk purchase's answer, with the names of the items asked for. */
interface Purchase {
  /** Kept from the list as it was, since skipped items may be gone from it. */
  names: Map<string, string>;
  result: PurchaseReceiptShoppingItemsResponse;
}

interface PickerProps {
  eligible: UnpurchasedShoppingItem[];
  matches: ReceiptShoppingMatch[];
  /** Why there are no suggestions, while `suggestions` is `null`. */
  noSuggestions: string;
  onPurchased: (purchase: Purchase) => void;
  receipt: Receipt;
  /** The suggestion query, or `null` while AI is off, unavailable, or used up. */
  suggestions: { error: Error | null; isPending: boolean } | null;
}

/** The suggested matches first, preselected, then the rest of the list to pick by hand. */
function Picker({
  eligible,
  matches,
  receipt,
  suggestions,
  noSuggestions,
  onPurchased,
}: PickerProps) {
  const householdId = useHouseholdId();
  const queryClient = useQueryClient();
  // Only what the member changed; the rest follows the suggestions.
  const [picked, setPicked] = useState<Map<string, boolean>>(new Map());
  const defaults = preselected(matches);
  const isPicked = (id: string) => picked.get(id) ?? defaults.has(id);
  const toggle = (id: string, value: boolean) =>
    setPicked((current) => new Map(current).set(id, value));

  const others = unmatchedItems(eligible, matches);
  const chosen = eligible.filter(({ id }) => isPicked(id)).map(({ id }) => id);
  const tooMany = chosen.length > MAX_RECEIPT_PURCHASES;
  const purchase = useMutation({
    mutationFn: () =>
      api("purchaseReceiptShoppingItems", {
        params: { householdId, receiptId: receipt.id },
        body: { itemIds: chosen },
      }),
    onSuccess: (result) => {
      onPurchased({
        result,
        names: new Map(eligible.map((item) => [item.id, item.name])),
      });
      // The next visit asks again, rather than suggesting what was just bought.
      queryClient.removeQueries({
        queryKey: matchesQuery(householdId, receipt.id).queryKey,
      });
    },
    onSettled: () =>
      invalidate(queryClient, [
        queryKeys.endpoint("listShoppingItems", { params: { householdId } }),
      ]),
  });
  const receiptItemName = (id: string) =>
    receipt.items.find((item) => item.id === id)?.name ?? "";

  return (
    <div className="flex flex-col gap-6">
      {suggestions ? (
        <section aria-labelledby="suggested" className="flex flex-col gap-2">
          <h2 className="text-base font-medium" id="suggested">
            Suggested from the receipt
          </h2>
          <SuggestionState matches={matches} suggestions={suggestions}>
            <ul className="flex flex-col divide-y rounded-xl border">
              {matches.map((match) => (
                <PickRow
                  checked={isPicked(match.shoppingItem.id)}
                  item={match.shoppingItem}
                  key={match.shoppingItem.id}
                  onCheckedChange={(value) =>
                    toggle(match.shoppingItem.id, value)
                  }
                >
                  <MatchDetail
                    match={match}
                    receiptItem={receiptItemName(match.receiptItemId)}
                  />
                </PickRow>
              ))}
            </ul>
          </SuggestionState>
        </section>
      ) : (
        <Alert>
          <SparklesIcon aria-hidden />
          <AlertDescription>
            {noSuggestions} Pick what the receipt bought.
          </AlertDescription>
        </Alert>
      )}
      {others.length > 0 ? (
        <section aria-labelledby="others" className="flex flex-col gap-2">
          <h2 className="text-base font-medium" id="others">
            {suggestions ? "Also on the list" : "On the list"}
          </h2>
          <ul className="flex flex-col divide-y rounded-xl border">
            {others.map((item) => (
              <PickRow
                checked={isPicked(item.id)}
                item={item}
                key={item.id}
                onCheckedChange={(value) => toggle(item.id, value)}
              />
            ))}
          </ul>
          <p className="text-muted-foreground text-sm">
            Items added after this receipt aren't shown.
          </p>
        </section>
      ) : null}
      <div className="bg-background sticky bottom-0 -mx-4 flex flex-col gap-2 border-t px-4 py-3 sm:mx-0 sm:flex-row sm:items-center sm:justify-end sm:rounded-xl sm:border">
        {purchase.isError ? (
          <p className="text-destructive text-sm sm:mr-auto" role="alert">
            {errorMessage(purchase.error)}
          </p>
        ) : null}
        {tooMany ? (
          <p className="text-destructive text-sm sm:mr-auto" role="alert">
            Pick at most {MAX_RECEIPT_PURCHASES} items at once.
          </p>
        ) : null}
        <Button
          disabled={chosen.length === 0 || tooMany || purchase.isPending}
          onClick={() => purchase.mutate()}
          type="button"
        >
          {purchase.isPending ? <Spinner data-icon="inline-start" /> : null}
          {chosen.length === 1
            ? "Mark 1 item bought"
            : `Mark ${chosen.length} items bought`}
        </Button>
      </div>
    </div>
  );
}

/** The suggestions while they load, why they failed, or that none were found. */
function SuggestionState({
  suggestions,
  matches,
  children,
}: {
  children: ReactNode;
  matches: ReceiptShoppingMatch[];
  suggestions: { error: Error | null; isPending: boolean };
}) {
  if (suggestions.isPending) {
    return (
      <ListSkeleton label="Looking for items the receipt bought" rows={2} />
    );
  }
  if (suggestions.error) {
    return (
      <Alert variant="destructive">
        <CircleAlertIcon aria-hidden />
        <AlertTitle>Couldn't suggest items</AlertTitle>
        <AlertDescription>
          {errorMessage(suggestions.error)} You can still pick them below.
        </AlertDescription>
      </Alert>
    );
  }
  if (matches.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        Nothing on the list looks like it's on the receipt.
      </p>
    );
  }
  return children;
}

function MatchDetail({
  match,
  receiptItem,
}: {
  match: ReceiptShoppingMatch;
  receiptItem: string;
}) {
  const confidence = CONFIDENCE_LABELS[match.confidence];
  return (
    <span className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
      <span>On the receipt: {receiptItem}</span>
      {confidence ? <Badge variant="secondary">{confidence}</Badge> : null}
      {match.partial ? (
        <Badge variant="outline">Maybe not all of it</Badge>
      ) : null}
    </span>
  );
}

function PickRow({
  item,
  checked,
  onCheckedChange,
  children,
}: {
  checked: boolean;
  children?: ReactNode;
  item: UnpurchasedShoppingItem;
  onCheckedChange: (checked: boolean) => void;
}) {
  const nameId = useId();
  const detailId = useId();
  const quantity = formatQuantity(item);
  return (
    <li>
      <label className="hover:bg-muted/50 flex cursor-pointer items-start gap-3 px-4 py-3">
        <Checkbox
          aria-describedby={children ? detailId : undefined}
          aria-labelledby={nameId}
          checked={checked}
          className="mt-0.5"
          onCheckedChange={onCheckedChange}
        />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="font-medium" id={nameId}>
            {item.name}
            {quantity ? (
              <span className="text-muted-foreground font-normal">
                {" "}
                {quantity}
              </span>
            ) : null}
          </span>
          {children ? <span id={detailId}>{children}</span> : null}
        </span>
      </label>
    </li>
  );
}

/** What was marked, and what wasn't and why, in the order picked. */
function purchasedTitle(count: number): string {
  if (count === 0) {
    return "Nothing was marked bought";
  }
  return count === 1 ? "Marked 1 item bought" : `Marked ${count} items bought`;
}

function PurchaseResult({
  purchase: { result, names },
}: {
  purchase: Purchase;
}) {
  const householdId = useHouseholdId();
  const count = result.purchased.length;
  return (
    <div className="flex flex-col gap-4">
      <Alert>
        <CircleCheckIcon aria-hidden />
        <AlertTitle>{purchasedTitle(count)}</AlertTitle>
        {count > 0 ? (
          <AlertDescription>
            {result.purchased.map(({ name }) => name).join(", ")}
          </AlertDescription>
        ) : null}
      </Alert>
      {result.skipped.length > 0 ? (
        <section aria-labelledby="skipped" className="flex flex-col gap-2">
          <h2 className="text-base font-medium" id="skipped">
            Not marked
          </h2>
          <ul className="flex flex-col divide-y rounded-xl border">
            {result.skipped.map(({ itemId, reason }) => (
              <li className="px-4 py-3" key={itemId}>
                <span className="font-medium">
                  {names.get(itemId) ?? "An item"}
                </span>
                : {SKIP_REASONS[reason]}.
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Link
          className={buttonVariants()}
          href={householdPath(householdId, "shopping")}
        >
          <ShoppingCartIcon aria-hidden data-icon="inline-start" />
          Open the shopping list
        </Link>
      </div>
    </div>
  );
}
