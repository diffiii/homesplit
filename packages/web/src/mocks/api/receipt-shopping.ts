import type {
  PurchasedShoppingItem,
  PurchaseReceiptShoppingItemsResponse,
  ReceiptShoppingMatch,
  UnpurchasedShoppingItem,
} from "@homesplit/contracts";
import type {
  MockDb,
  MockReceipt,
  MockReceiptItem,
  MockShoppingItem,
} from "../db";
import { conflict } from "../errors";
import type { MockRoutes } from "../routes";
import { assertAiAvailable, consumeAiRequest } from "./ai";
import { asc, findInHousehold, sortBy } from "./shared";
import { renderShoppingItem } from "./shopping";

/** Most unpurchased items the backend sends to the model. */
const MAX_SHOPPING_ITEMS = 200;

/** Receipt words the mock "model" knows in English, for the Polish sample receipt. */
const TRANSLATIONS: Record<string, string> = {
  chleb: "bread",
  jabłka: "apples",
  jajka: "eggs",
  kawa: "coffee",
  mleko: "milk",
  piwo: "beer",
};

const WORD = /\p{L}{3,}/gu;

const wordsOf = (name: string) => name.toLowerCase().match(WORD) ?? [];

/**
 * How sure the mock is that a receipt line bought a list item: `high` when
 * they share a word, `medium` when a translated word matches, or `null`.
 */
function confidenceOf(
  receiptItem: MockReceiptItem,
  shoppingItem: MockShoppingItem
): "high" | "medium" | null {
  const wanted = new Set(wordsOf(shoppingItem.name));
  const words = wordsOf(receiptItem.name);
  if (words.some((word) => wanted.has(word))) {
    return "high";
  }
  return words.some((word) => wanted.has(TRANSLATIONS[word] ?? ""))
    ? "medium"
    : null;
}

function assertConfirmed(
  receipt: MockReceipt
): asserts receipt is MockReceipt & {
  confirmedAt: string;
  payerId: string;
} {
  if (
    receipt.status !== "confirmed" ||
    receipt.confirmedAt === null ||
    receipt.payerId === null
  ) {
    throw conflict("RECEIPT_NOT_CONFIRMED", "Confirm the receipt first");
  }
}

/** What the receipt could have bought: unpurchased items added by its confirmation. */
const candidates = (db: MockDb, householdId: string, confirmedAt: string) =>
  sortBy(
    db.state.shoppingItems.filter(
      (item) =>
        item.householdId === householdId &&
        item.purchasedAt === null &&
        item.addedAt <= confirmedAt
    ),
    asc((item) => item.addedAt),
    asc((item) => item.id)
  ).slice(0, MAX_SHOPPING_ITEMS);

/**
 * The first receipt line each list item matches. Partial when the line has
 * fewer units than the list asks for; a unit such as "l" isn't compared.
 */
function suggest(
  db: MockDb,
  receipt: MockReceipt & { confirmedAt: string }
): ReceiptShoppingMatch[] {
  return candidates(db, receipt.householdId, receipt.confirmedAt).flatMap(
    (shoppingItem) => {
      for (const receiptItem of receipt.items) {
        const confidence = confidenceOf(receiptItem, shoppingItem);
        if (confidence) {
          return [
            {
              shoppingItem: renderShoppingItem(
                db,
                shoppingItem
              ) as UnpurchasedShoppingItem,
              receiptItemId: receiptItem.id,
              confidence,
              partial:
                shoppingItem.unit === null &&
                receiptItem.quantity < shoppingItem.quantity,
            },
          ];
        }
      }
      return [];
    }
  );
}

export const receiptShoppingRoutes: MockRoutes = {
  suggestReceiptShoppingMatches: {
    module: "shopping",
    resolve: ({ db, household, params }) => {
      const receipt = findInHousehold(
        db.state.receipts,
        household.id,
        params.receiptId
      );
      assertConfirmed(receipt);
      assertAiAvailable(db, household);
      // Like the backend, nothing to match uses no request.
      if (
        candidates(db, household.id, receipt.confirmedAt).length === 0 ||
        receipt.items.length === 0
      ) {
        return { matches: [] };
      }
      consumeAiRequest(db, household);
      return { matches: suggest(db, receipt) };
    },
  },

  purchaseReceiptShoppingItems: {
    module: "shopping",
    resolve: ({ db, household, params, body }) => {
      const receipt = findInHousehold(
        db.state.receipts,
        household.id,
        params.receiptId
      );
      assertConfirmed(receipt);
      const purchased: PurchasedShoppingItem[] = [];
      const skipped: PurchaseReceiptShoppingItemsResponse["skipped"] = [];
      for (const itemId of body.itemIds) {
        const item = db.state.shoppingItems.find(
          ({ id, householdId }) => id === itemId && householdId === household.id
        );
        if (!item) {
          skipped.push({ itemId, reason: "NOT_FOUND" });
        } else if (item.purchasedAt !== null) {
          skipped.push({ itemId, reason: "ALREADY_PURCHASED" });
        } else if (item.addedAt > receipt.confirmedAt) {
          skipped.push({ itemId, reason: "ADDED_LATER" });
        } else {
          Object.assign(item, {
            purchasedAt: receipt.confirmedAt,
            purchasedById: receipt.payerId,
          });
          purchased.push(renderShoppingItem(db, item) as PurchasedShoppingItem);
        }
      }
      return { purchased, skipped };
    },
  },
};
