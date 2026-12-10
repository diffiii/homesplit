import type {
  ReceiptShoppingMatch,
  ShoppingItem,
  UnpurchasedShoppingItem,
} from "@homesplit/contracts";
import { describe, expect, it } from "vitest";
import {
  eligibleItems,
  eligibleMatches,
  preselected,
  unmatchedItems,
} from "./receipt-shopping";

const USER = {
  id: "00000000-0000-4000-8000-000000000001",
  name: "Alice",
  imageUrl: null,
};

const item = (id: string, addedAt: string, purchased = false): ShoppingItem => {
  const base = {
    id,
    householdId: "00000000-0000-4000-8000-0000000000bb",
    name: id,
    quantity: 1,
    unit: null,
    addedBy: USER,
    addedAt,
  };
  return purchased
    ? {
        ...base,
        isPurchased: true,
        purchasedBy: USER,
        purchasedAt: "2026-11-10T12:00:00.000Z",
      }
    : { ...base, isPurchased: false, purchasedBy: null, purchasedAt: null };
};

const match = (
  shoppingItem: ShoppingItem,
  partial = false
): ReceiptShoppingMatch => ({
  shoppingItem: shoppingItem as UnpurchasedShoppingItem,
  receiptItemId: "00000000-0000-4000-8000-0000000000cc",
  confidence: "high",
  partial,
});

const CONFIRMED_AT = "2026-11-10T10:00:00.000Z";

describe("eligibleItems", () => {
  it("keeps unpurchased items added by the confirmation, oldest first", () => {
    const items = [
      item("bread", "2026-11-09T08:00:00.000Z"),
      item("milk", "2026-11-08T08:00:00.000Z"),
      item("eggs", "2026-11-08T09:00:00.000Z", true),
      item("exactly", CONFIRMED_AT),
      item("later", "2026-11-10T10:00:00.001Z"),
    ];

    expect(eligibleItems(items, CONFIRMED_AT).map(({ id }) => id)).toEqual([
      "milk",
      "bread",
      "exactly",
    ]);
  });
});

describe("preselected and unmatchedItems", () => {
  it("ticks full matches only, and leaves the rest for picking by hand", () => {
    const milk = item("milk", "2026-11-08T08:00:00.000Z");
    const flour = item("flour", "2026-11-08T09:00:00.000Z");
    const coffee = item("coffee", "2026-11-08T10:00:00.000Z");
    const matches = [match(milk), match(flour, true)];

    expect([...preselected(matches)]).toEqual(["milk"]);
    expect(
      unmatchedItems(
        [milk, flour, coffee] as UnpurchasedShoppingItem[],
        matches
      ).map(({ id }) => id)
    ).toEqual(["coffee"]);
  });
});

describe("eligibleMatches", () => {
  it("drops suggestions for items no longer on the list to buy", () => {
    const milk = item("milk", "2026-11-08T08:00:00.000Z");
    const bread = item("bread", "2026-11-08T09:00:00.000Z");
    const matches = [match(milk), match(bread)];

    expect(
      eligibleMatches(matches, [bread] as UnpurchasedShoppingItem[]).map(
        ({ shoppingItem }) => shoppingItem.id
      )
    ).toEqual(["bread"]);
  });
});
