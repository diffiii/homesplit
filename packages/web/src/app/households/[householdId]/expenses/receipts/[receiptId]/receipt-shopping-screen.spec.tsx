import { screen, waitFor, within } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";
import { HouseholdShell } from "@/components/shell/household-shell";
import { exhaustAiRequests } from "@/mocks/api/ai";
import type { MockReceipt, MockShoppingItem } from "@/mocks/db";
import { expectNoAxeViolations } from "@/test/axe";
import { db, server } from "@/test/mock-server";
import { renderWithProviders } from "@/test/render";
import { ReceiptShoppingScreen } from "./receipt-shopping-screen";

const HOUR = 60 * 60 * 1000;

const MILK = /^Milk/u;
const ALSO_ON_THE_LIST = /on the list$/u;
const FROM_MLEKO = /On the receipt: Mleko 2% 1L/u;
const PARTIAL = /Maybe not all of it/u;

const flat = () => {
  const found = db.state.households.find(
    ({ name }) => name === "Flat on Piękna"
  );
  if (!found) {
    throw new Error("The scenario has no Flat on Piękna");
  }
  return found;
};

const userId = (name: string) => {
  const found = db.state.users.find((user) => user.name === name);
  if (!found) {
    throw new Error(`The scenario has no ${name}`);
  }
  return found.id;
};

const shoppingItem = (name: string): MockShoppingItem => {
  const found = db.state.shoppingItems.find(
    (item) => item.householdId === flat().id && item.name === name
  );
  if (!found) {
    throw new Error(`The scenario has no ${name} on the list`);
  }
  return found;
};

const CONFIRMED_AT = new Date(Date.now() - HOUR).toISOString();

/**
 * The Carrefour receipt, confirmed an hour ago with Celina paying, with
 * lines the mock matches to the flat's Milk and Bread, and to a Beer item
 * that asks for more than the receipt bought. Butter is added afterwards.
 */
function confirmedReceipt(): MockReceipt {
  const receipt = db.state.receipts.find(
    ({ merchant }) => merchant === "Carrefour Express"
  );
  if (!receipt) {
    throw new Error("The scenario has no Carrefour Express receipt");
  }
  const line = (name: string, quantity: number, position: number) => ({
    id: crypto.randomUUID(),
    position,
    name,
    quantity,
    unitPriceCents: 100,
    discountCents: 0,
    totalCents: quantity * 100,
    assignments: [],
  });
  Object.assign(receipt, {
    status: "confirmed",
    payerId: userId("Celina Wiśniewska"),
    confirmedAt: CONFIRMED_AT,
    items: [
      line("Mleko 2% 1L", 2, 0),
      line("Chleb żytni", 1, 1),
      line("Beer 0.5 L", 3, 2),
    ],
  });
  const add = (name: string, quantity: number, addedAt: string) =>
    db.state.shoppingItems.push({
      id: crypto.randomUUID(),
      householdId: flat().id,
      name,
      quantity,
      unit: null,
      addedById: userId("Alice Nowak"),
      addedAt,
      purchasedAt: null,
      purchasedById: null,
    });
  add("Beer", 6, new Date(Date.now() - 3 * HOUR).toISOString());
  add("Butter", 1, new Date().toISOString());
  return receipt;
}

function renderShopping(receiptId: string) {
  const householdId = flat().id;
  return renderWithProviders(
    <HouseholdShell householdId={householdId}>
      <ReceiptShoppingScreen />
    </HouseholdShell>,
    {
      url: `/households/${householdId}/expenses/receipts/${receiptId}/shopping`,
      params: { householdId, receiptId },
    }
  );
}

const suggested = () =>
  screen.getByRole("region", { name: "Suggested from the receipt" });

const others = () => screen.getByRole("region", { name: ALSO_ON_THE_LIST });

/** A row's checkbox, named by the item and its quantity, such as "Milk 2 l". */
const checkbox = (name: string, container: HTMLElement) =>
  within(container).getByRole("checkbox", {
    name: (accessibleName) => accessibleName.startsWith(name),
  });

// jsdom sees both navs labelled "Household"; a browser shows one per screen size.
const AXE_OPTIONS = { rules: { "landmark-unique": { enabled: false } } };

describe("ReceiptShoppingScreen", () => {
  it("preselects the suggestions next to their receipt lines, except a partial one", async () => {
    flat().features.ai = true;
    const { id } = confirmedReceipt();
    renderShopping(id);

    await screen.findByRole("checkbox", { name: MILK });
    const region = suggested();
    expect(checkbox("Milk", region)).toBeChecked();
    expect(checkbox("Milk", region)).toHaveAccessibleDescription(FROM_MLEKO);
    expect(checkbox("Bread", region)).toBeChecked();
    expect(checkbox("Beer", region)).not.toBeChecked();
    expect(checkbox("Beer", region)).toHaveAccessibleDescription(PARTIAL);
    // Coffee beans matched nothing; Butter came after the receipt.
    expect(checkbox("Coffee beans", others())).not.toBeChecked();
    expect(screen.queryByText("Butter")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Mark 2 items bought" })
    ).toBeEnabled();
    await expectNoAxeViolations(document.body, AXE_OPTIONS);
  });

  it("marks the picked items bought by the payer at the confirmation time", async () => {
    flat().features.ai = true;
    const { id } = confirmedReceipt();
    const { user } = renderShopping(id);

    await screen.findByRole("checkbox", { name: MILK });
    await user.click(checkbox("Bread", suggested()));
    await user.click(checkbox("Coffee beans", others()));
    await user.click(
      screen.getByRole("button", { name: "Mark 2 items bought" })
    );

    expect(await screen.findByText("Marked 2 items bought")).toBeVisible();
    for (const name of ["Milk", "Coffee beans"]) {
      expect(shoppingItem(name)).toMatchObject({
        purchasedById: userId("Celina Wiśniewska"),
        purchasedAt: CONFIRMED_AT,
      });
    }
    expect(shoppingItem("Bread").purchasedAt).toBeNull();
    expect(
      screen.getByRole("link", { name: "Open the shopping list" })
    ).toHaveAttribute("href", `/households/${flat().id}/shopping`);
  });

  it("reports items bought or deleted in the meantime", async () => {
    flat().features.ai = true;
    const { id } = confirmedReceipt();
    const { user } = renderShopping(id);
    await screen.findByRole("checkbox", { name: MILK });

    Object.assign(shoppingItem("Milk"), {
      purchasedAt: new Date().toISOString(),
      purchasedById: userId("Alice Nowak"),
    });
    db.state.shoppingItems = db.state.shoppingItems.filter(
      (item) => item.id !== shoppingItem("Bread").id
    );
    await user.click(
      screen.getByRole("button", { name: "Mark 2 items bought" })
    );

    expect(await screen.findByText("Nothing was marked bought")).toBeVisible();
    const skipped = screen.getByRole("region", { name: "Not marked" });
    expect(skipped).toHaveTextContent(
      "Milk: someone marked it bought in the meantime."
    );
    expect(skipped).toHaveTextContent("Bread: it was deleted from the list.");
  });

  it("lets the member pick by hand while AI is off", async () => {
    const { id } = confirmedReceipt();
    const { user } = renderShopping(id);

    expect(
      await screen.findByText(
        "AI is off, so there are no suggestions. Pick what the receipt bought."
      )
    ).toBeVisible();
    const list = screen.getByRole("region", { name: "On the list" });
    expect(
      within(list)
        .getAllByRole("checkbox")
        .every((box) => box.getAttribute("aria-checked") === "false")
    ).toBe(true);
    const mark = screen.getByRole("button", { name: "Mark 0 items bought" });
    expect(mark).toBeDisabled();

    await user.click(checkbox("Beer", list));
    await user.click(
      screen.getByRole("button", { name: "Mark 1 item bought" })
    );

    await waitFor(() =>
      expect(shoppingItem("Beer").purchasedAt).toBe(CONFIRMED_AT)
    );
  });

  it("still offers the list by hand when suggesting fails", async () => {
    flat().features.ai = true;
    const { id } = confirmedReceipt();
    server.use(
      http.post(
        "*/api/households/:householdId/receipts/:receiptId/shopping-matches",
        () =>
          HttpResponse.json(
            {
              code: "AI_LIMIT_EXCEEDED",
              message: "The household's daily AI limit is used up",
            },
            { status: 429 }
          )
      )
    );
    renderShopping(id);

    expect(await screen.findByText("Couldn't suggest items")).toBeVisible();
    expect(
      screen.getByText(
        "The household has used all of today's AI requests. More are available tomorrow. You can still pick them below."
      )
    ).toBeVisible();
    expect(checkbox("Milk", others())).not.toBeChecked();
  });

  it("doesn't ask for suggestions once the AI requests are used up", async () => {
    flat().features.ai = true;
    exhaustAiRequests(db, flat().id);
    const { id } = confirmedReceipt();
    renderShopping(id);

    expect(
      await screen.findByText(
        "The household has used all of today's AI requests, so there are no suggestions.",
        { exact: false }
      )
    ).toHaveTextContent("Pick what the receipt bought.");
    expect(
      checkbox("Milk", screen.getByRole("region", { name: "On the list" }))
    ).not.toBeChecked();
  });

  it("asks to add the receipt as an expense first", async () => {
    const lidl = db.state.receipts.find(({ merchant }) => merchant === "Lidl");
    if (!lidl) {
      throw new Error("The scenario has no Lidl receipt");
    }
    renderShopping(lidl.id);

    expect(
      await screen.findByText("Add the receipt as an expense first")
    ).toBeVisible();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });
});
