ALTER TABLE "receipts" ADD COLUMN "payer_id" uuid;--> statement-breakpoint
ALTER TABLE "receipts" ADD COLUMN "confirmed_at" timestamp with time zone;--> statement-breakpoint
-- Receipts confirmed before these columns: a linked one takes its expense's
-- payer and creation time, which is when it was confirmed. An unlinked one,
-- whose expense's amounts were edited, takes who scanned it, the payer a
-- confirm defaults to, and when it last changed.
UPDATE "receipts"
SET
  "payer_id" = COALESCE(
    (
      SELECT "expense_payers"."user_id"
      FROM "expense_payers"
      WHERE "expense_payers"."expense_id" = "receipts"."expense_id"
      ORDER BY "expense_payers"."amount_cents" DESC, "expense_payers"."user_id"
      LIMIT 1
    ),
    "receipts"."created_by_id"
  ),
  "confirmed_at" = COALESCE(
    (
      SELECT "expenses"."created_at"
      FROM "expenses"
      WHERE "expenses"."id" = "receipts"."expense_id"
    ),
    "receipts"."updated_at"
  )
WHERE "receipts"."status" = 'confirmed';--> statement-breakpoint
ALTER TABLE "receipts" ADD CONSTRAINT "receipts_payer_id_user_id_fk" FOREIGN KEY ("payer_id") REFERENCES "public"."user"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipts" ADD CONSTRAINT "receipts_payer_party_fk" FOREIGN KEY ("household_id","payer_id") REFERENCES "public"."household_membership_history"("organization_id","user_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "receipts" ADD CONSTRAINT "receipts_confirmation" CHECK (("receipts"."status" = 'confirmed') = ("receipts"."confirmed_at" IS NOT NULL) AND ("receipts"."confirmed_at" IS NULL) = ("receipts"."payer_id" IS NULL));
