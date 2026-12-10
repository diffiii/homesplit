import type {
  ReceiptShoppingMatch,
  ShoppingItem,
  ShoppingMatchConfidence,
  SkippedShoppingItemReason,
  UnpurchasedShoppingItem,
} from "@homesplit/contracts";

/**
 * The items a receipt confirmed at `confirmedAt` could have bought: those
 * still unpurchased and added by then, in the list's order. Later items are
 * left out, as the API skips them.
 */
export function eligibleItems(
  items: readonly ShoppingItem[],
  confirmedAt: string
): UnpurchasedShoppingItem[] {
  const until = Date.parse(confirmedAt);
  return items
    .filter(
      (item): item is UnpurchasedShoppingItem =>
        !item.isPurchased && Date.parse(item.addedAt) <= until
    )
    .sort(
      (a, b) =>
        Date.parse(a.addedAt) - Date.parse(b.addedAt) ||
        a.id.localeCompare(b.id)
    );
}

/**
 * The suggestions still on the list to tick off. They're asked once per
 * visit, so items bought or deleted since are dropped from them.
 */
export function eligibleMatches(
  matches: readonly ReceiptShoppingMatch[],
  eligible: readonly UnpurchasedShoppingItem[]
): ReceiptShoppingMatch[] {
  const ids = new Set(eligible.map(({ id }) => id));
  return matches.filter(({ shoppingItem }) => ids.has(shoppingItem.id));
}

/** The suggestions ticked at first: all but partial matches, which may not cover the item. */
export function preselected(
  matches: readonly ReceiptShoppingMatch[]
): Set<string> {
  return new Set(
    matches
      .filter(({ partial }) => !partial)
      .map(({ shoppingItem }) => shoppingItem.id)
  );
}

/** The eligible items no suggestion covers, for picking by hand. */
export function unmatchedItems(
  eligible: readonly UnpurchasedShoppingItem[],
  matches: readonly ReceiptShoppingMatch[]
): UnpurchasedShoppingItem[] {
  const matched = new Set(matches.map(({ shoppingItem }) => shoppingItem.id));
  return eligible.filter(({ id }) => !matched.has(id));
}

/** How a suggestion's confidence reads next to it; a sure one needs no word. */
export const CONFIDENCE_LABELS: Record<ShoppingMatchConfidence, string | null> =
  {
    high: null,
    medium: "Likely",
    low: "Not sure",
  };

/** Why an item wasn't marked, as the end of "Milk wasn't marked: …". */
export const SKIP_REASONS: Record<SkippedShoppingItemReason, string> = {
  ALREADY_PURCHASED: "someone marked it bought in the meantime",
  NOT_FOUND: "it was deleted from the list",
  ADDED_LATER: "it was added to the list after this receipt",
};
