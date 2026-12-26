import type { MigrationInterface, QueryRunner } from 'typeorm';

/*
 * Adds `subscription_plan` and gives `subscription` the terms it renews under: a copy of the price,
 * VAT, quantity and interval, the current period, the renewal bookkeeping, and a reference split
 * into series code and number like every other document. A subscription is now keyed on its order
 * line, so `IDX_subscription_order_id` stops being unique. `subscription_evidence` records the
 * attempt and period, and may name no invoice - a renewal whose document could not be raised.
 *
 * The new `subscription` columns are NOT NULL without a default, and `ref_code` is dropped and
 * re-added to narrow it. Both hold only because the table is empty - nothing has written a
 * subscription yet. On a database that holds rows this fails rather than invent terms for them.
 */
export class SubscriptionPlan1796800368746 implements MigrationInterface {
	name = 'SubscriptionPlan1796800368746';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.query(
			`DROP INDEX "public"."IDX_subscription_ref_code"`,
		);
		await queryRunner.query(
			`DROP INDEX "public"."IDX_subscription_end_at"`,
		);
		await queryRunner.query(
			`DROP INDEX "public"."IDX_subscription_user_id"`,
		);
		await queryRunner.query(
			`DROP INDEX "public"."IDX_subscription_order_id"`,
		);
		await queryRunner.query(
			`DROP INDEX "public"."IDX_subscription_evidence_status"`,
		);
		await queryRunner.query(
			`COMMENT ON TABLE "subscription" IS 'Recurring subscriptions started from an order line'`,
		);
		await queryRunner.query(
			`CREATE TYPE "public"."subscription_plan_interval_unit_enum" AS ENUM('day', 'week', 'month', 'year')`,
		);
		await queryRunner.query(
			`CREATE TABLE "subscription_plan" ("id" uuid NOT NULL DEFAULT uuidv7(), "created_at" TIMESTAMP NOT NULL DEFAULT now(), "updated_at" TIMESTAMP DEFAULT now(), "deleted_at" TIMESTAMP, "variant_id" uuid NOT NULL, "interval_unit" "public"."subscription_plan_interval_unit_enum" NOT NULL, "interval_count" smallint NOT NULL, "grace_period" smallint NOT NULL DEFAULT '0', "retry_count" smallint NOT NULL DEFAULT '3', "retry_interval" smallint NOT NULL DEFAULT '2', "is_active" boolean NOT NULL DEFAULT true, CONSTRAINT "CHK_10c16e3c1204182cff5532a7dc" CHECK ((retry_interval > 0)), CONSTRAINT "CHK_73fae4916bd5b029047a394912" CHECK ((retry_count >= 0)), CONSTRAINT "CHK_9b9a4c184314fe849a4381a807" CHECK ((grace_period >= 0)), CONSTRAINT "CHK_4891bae0bd87a9195086417b09" CHECK ((interval_count > 0)), CONSTRAINT "PK_5fde988e5d9b9a522d70ebec27c" PRIMARY KEY ("id")); COMMENT ON COLUMN "subscription_plan"."interval_count" IS 'How many \`interval_unit\` one period lasts - 3 x month is a quarter'; COMMENT ON COLUMN "subscription_plan"."grace_period" IS 'Days past the period end a subscription with an unpaid renewal keeps its access'; COMMENT ON COLUMN "subscription_plan"."retry_count" IS 'Retries after the first collection attempt before an unpaid renewal lapses'; COMMENT ON COLUMN "subscription_plan"."retry_interval" IS 'Days between collection attempts'; COMMENT ON COLUMN "subscription_plan"."is_active" IS 'Whether ordering the variant starts a new subscription'`,
		);
		await queryRunner.query(
			`CREATE UNIQUE INDEX "IDX_subscription_plan_variant_id" ON "subscription_plan"  ("variant_id") WHERE deleted_at IS NULL`,
		);
		await queryRunner.query(
			`COMMENT ON TABLE "subscription_plan" IS 'Recurring terms a product variant is sold under'`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" DROP COLUMN "end_at"`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" DROP COLUMN "start_at"`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" ADD "order_line_id" uuid NOT NULL`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" ADD "plan_id" uuid NOT NULL`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" ADD "ref_number" integer NOT NULL`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "subscription"."ref_number" IS 'Sequential number within the series'`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" ADD "price" numeric(12,2) NOT NULL`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "subscription"."price" IS 'Unit price excluding VAT, before discount, in \`currency\`'`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" ADD "currency" character(3) NOT NULL DEFAULT 'RON'`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" ADD "vat_rate" numeric(5,2) NOT NULL`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" ADD "quantity" numeric(12,2) NOT NULL`,
		);
		await queryRunner.query(
			`CREATE TYPE "public"."subscription_interval_unit_enum" AS ENUM('day', 'week', 'month', 'year')`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" ADD "interval_unit" "public"."subscription_interval_unit_enum" NOT NULL`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" ADD "interval_count" smallint NOT NULL`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" ADD "current_period_start" TIMESTAMP NOT NULL`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" ADD "current_period_end" TIMESTAMP NOT NULL`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "subscription"."current_period_end" IS 'End of the paid period; access runs to here plus grace_period'`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" ADD "canceled_at" TIMESTAMP`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "subscription"."canceled_at" IS 'When the cancel was asked for; the subscription may run to its period end'`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" ADD "ended_at" TIMESTAMP`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "subscription"."ended_at" IS 'When the subscription stopped - canceled or expired'`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" ADD "renewal_invoice_id" uuid`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "subscription"."renewal_invoice_id" IS 'The renewal document raised for the next period, until it is settled'`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" ADD "retry_attempts" smallint NOT NULL DEFAULT '0'`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "subscription"."retry_attempts" IS 'Collection attempts made for the current renewal'`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription_evidence" ADD "attempt" smallint NOT NULL`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "subscription_evidence"."attempt" IS 'Which collection attempt of the renewal this was, from 1'`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription_evidence" ADD "period_end" TIMESTAMP NOT NULL`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "subscription_evidence"."period_end" IS 'End of the period the renewal was for'`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" DROP COLUMN "ref_code"`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" ADD "ref_code" character varying(10) NOT NULL`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "subscription"."ref_code" IS 'Series code allocated from document_series, e.g. S'`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "subscription"."next_billing_at" IS 'Next renewal or collection attempt; null when nothing is due (auto-renew off, paused, ended)'`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "subscription"."grace_period" IS 'Days past the period end an unpaid renewal keeps its access'`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "subscription"."retry_count" IS 'Retries after the first collection attempt before an unpaid renewal lapses'`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "subscription"."retry_interval" IS 'Days between collection attempts'`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription_evidence" DROP CONSTRAINT "FK_ce67597df9377e2f93ef86c667a"`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription_evidence" ALTER COLUMN "invoice_id" DROP NOT NULL`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "subscription_evidence"."invoice_id" IS 'The renewal document; null when raising it was what failed'`,
		);
		await queryRunner.query(
			`CREATE INDEX "IDX_subscription_order_id" ON "subscription"  ("order_id") `,
		);
		await queryRunner.query(
			`CREATE UNIQUE INDEX "IDX_subscription_order_line_id" ON "subscription"  ("order_line_id") WHERE deleted_at IS NULL`,
		);
		await queryRunner.query(
			`CREATE INDEX "IDX_subscription_plan_id" ON "subscription"  ("plan_id") `,
		);
		await queryRunner.query(
			`CREATE INDEX "IDX_subscription_renewal_invoice_id" ON "subscription"  ("renewal_invoice_id") `,
		);
		await queryRunner.query(
			`CREATE INDEX "IDX_subscription_user_id" ON "subscription"  ("user_id", "status") `,
		);
		await queryRunner.query(
			`CREATE INDEX "IDX_subscription_current_period_end" ON "subscription"  ("current_period_end") WHERE status = 'active' AND deleted_at IS NULL`,
		);
		await queryRunner.query(
			`CREATE INDEX "IDX_subscription_next_billing_at" ON "subscription"  ("next_billing_at") WHERE status = 'active' AND deleted_at IS NULL`,
		);
		await queryRunner.query(
			`CREATE UNIQUE INDEX "IDX_subscription_ref" ON "subscription"  ("ref_code", "ref_number") WHERE deleted_at IS NULL`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" ADD CONSTRAINT "CHK_6530c8c2f4e4a5bb5e1c187aec" CHECK ((retry_attempts >= 0))`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" ADD CONSTRAINT "CHK_0af575dbd18814ccebcbcd9cc8" CHECK ((retry_interval > 0))`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" ADD CONSTRAINT "CHK_6723306ddb88ac136cc05ddae7" CHECK ((retry_count >= 0))`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" ADD CONSTRAINT "CHK_34e982ccecd45520167c21fa82" CHECK ((grace_period >= 0))`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" ADD CONSTRAINT "CHK_6f3a2bedb5e3e25dd209e6c0f1" CHECK ((current_period_end > current_period_start))`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" ADD CONSTRAINT "CHK_52f78c46c604ce5567632532c5" CHECK ((interval_count > 0))`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" ADD CONSTRAINT "CHK_9960d9308646f28485ce03dbd0" CHECK ((quantity > 0))`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" ADD CONSTRAINT "CHK_abe6b5212f7f4eb1c1d38e6680" CHECK ((price >= 0))`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription_evidence" ADD CONSTRAINT "CHK_204e38913145561ec6c758022d" CHECK ((attempt > 0))`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription_plan" ADD CONSTRAINT "FK_b2592bcfe518f2732db8541519d" FOREIGN KEY ("variant_id") REFERENCES "product_variant"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" ADD CONSTRAINT "FK_a7d1dae98c94b131a89ea89559f" FOREIGN KEY ("order_line_id") REFERENCES "order_line"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" ADD CONSTRAINT "FK_5fde988e5d9b9a522d70ebec27c" FOREIGN KEY ("plan_id") REFERENCES "subscription_plan"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" ADD CONSTRAINT "FK_b3e581bcaadb60aa612b0566869" FOREIGN KEY ("renewal_invoice_id") REFERENCES "invoice"("id") ON DELETE SET NULL ON UPDATE NO ACTION`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription_evidence" ADD CONSTRAINT "FK_ce67597df9377e2f93ef86c667a" FOREIGN KEY ("invoice_id") REFERENCES "invoice"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
		);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.query(
			`ALTER TABLE "subscription_evidence" DROP CONSTRAINT "FK_ce67597df9377e2f93ef86c667a"`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" DROP CONSTRAINT "FK_b3e581bcaadb60aa612b0566869"`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" DROP CONSTRAINT "FK_5fde988e5d9b9a522d70ebec27c"`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" DROP CONSTRAINT "FK_a7d1dae98c94b131a89ea89559f"`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription_plan" DROP CONSTRAINT "FK_b2592bcfe518f2732db8541519d"`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription_evidence" DROP CONSTRAINT "CHK_204e38913145561ec6c758022d"`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" DROP CONSTRAINT "CHK_abe6b5212f7f4eb1c1d38e6680"`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" DROP CONSTRAINT "CHK_9960d9308646f28485ce03dbd0"`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" DROP CONSTRAINT "CHK_52f78c46c604ce5567632532c5"`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" DROP CONSTRAINT "CHK_6f3a2bedb5e3e25dd209e6c0f1"`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" DROP CONSTRAINT "CHK_34e982ccecd45520167c21fa82"`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" DROP CONSTRAINT "CHK_6723306ddb88ac136cc05ddae7"`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" DROP CONSTRAINT "CHK_0af575dbd18814ccebcbcd9cc8"`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" DROP CONSTRAINT "CHK_6530c8c2f4e4a5bb5e1c187aec"`,
		);
		await queryRunner.query(`DROP INDEX "public"."IDX_subscription_ref"`);
		await queryRunner.query(
			`DROP INDEX "public"."IDX_subscription_next_billing_at"`,
		);
		await queryRunner.query(
			`DROP INDEX "public"."IDX_subscription_current_period_end"`,
		);
		await queryRunner.query(
			`DROP INDEX "public"."IDX_subscription_user_id"`,
		);
		await queryRunner.query(
			`DROP INDEX "public"."IDX_subscription_renewal_invoice_id"`,
		);
		await queryRunner.query(
			`DROP INDEX "public"."IDX_subscription_plan_id"`,
		);
		await queryRunner.query(
			`DROP INDEX "public"."IDX_subscription_order_line_id"`,
		);
		await queryRunner.query(
			`DROP INDEX "public"."IDX_subscription_order_id"`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "subscription_evidence"."invoice_id" IS NULL`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription_evidence" ALTER COLUMN "invoice_id" SET NOT NULL`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription_evidence" ADD CONSTRAINT "FK_ce67597df9377e2f93ef86c667a" FOREIGN KEY ("invoice_id") REFERENCES "invoice"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "subscription"."retry_interval" IS 'Number of days between each renewal attempt'`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "subscription"."retry_count" IS 'Max count of renewals attempts before the subscription is marked as expired'`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "subscription"."grace_period" IS 'Number of days offered past end at as a grace period to allow renewals'`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "subscription"."next_billing_at" IS 'Next scheduled billing date'`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "subscription"."ref_code" IS 'Series code allocated from document_series, e.g. S'`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" DROP COLUMN "ref_code"`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" ADD "ref_code" character varying NOT NULL`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "subscription"."ref_code" IS 'Subscription reference code (e.g., S12345)'`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "subscription_evidence"."period_end" IS 'End of the period the renewal was for'`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription_evidence" DROP COLUMN "period_end"`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "subscription_evidence"."attempt" IS 'Which collection attempt of the renewal this was, from 1'`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription_evidence" DROP COLUMN "attempt"`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "subscription"."retry_attempts" IS 'Collection attempts made for the current renewal'`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" DROP COLUMN "retry_attempts"`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "subscription"."renewal_invoice_id" IS 'The renewal document raised for the next period, until it is settled'`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" DROP COLUMN "renewal_invoice_id"`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "subscription"."ended_at" IS 'When the subscription stopped - canceled or expired'`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" DROP COLUMN "ended_at"`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "subscription"."canceled_at" IS 'When the cancel was asked for; the subscription may run to its period end'`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" DROP COLUMN "canceled_at"`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "subscription"."current_period_end" IS 'End of the paid period; access runs to here plus grace_period'`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" DROP COLUMN "current_period_end"`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" DROP COLUMN "current_period_start"`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" DROP COLUMN "interval_count"`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" DROP COLUMN "interval_unit"`,
		);
		await queryRunner.query(
			`DROP TYPE "public"."subscription_interval_unit_enum"`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" DROP COLUMN "quantity"`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" DROP COLUMN "vat_rate"`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" DROP COLUMN "currency"`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "subscription"."price" IS 'Unit price excluding VAT, before discount, in \`currency\`'`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" DROP COLUMN "price"`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "subscription"."ref_number" IS 'Sequential number within the series'`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" DROP COLUMN "ref_number"`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" DROP COLUMN "plan_id"`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" DROP COLUMN "order_line_id"`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" ADD "start_at" TIMESTAMP`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "subscription"."start_at" IS 'When the subscription started'`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription" ADD "end_at" TIMESTAMP`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "subscription"."end_at" IS 'When the subscription ended (if canceled/expired)'`,
		);
		await queryRunner.query(`COMMENT ON TABLE "subscription_plan" IS NULL`);
		await queryRunner.query(
			`DROP INDEX "public"."IDX_subscription_plan_variant_id"`,
		);
		await queryRunner.query(`DROP TABLE "subscription_plan"`);
		await queryRunner.query(
			`DROP TYPE "public"."subscription_plan_interval_unit_enum"`,
		);
		await queryRunner.query(
			`COMMENT ON TABLE "subscription" IS 'Recurring subscriptions created from orders'`,
		);
		await queryRunner.query(
			`CREATE INDEX "IDX_subscription_evidence_status" ON "subscription_evidence" USING btree ("status") `,
		);
		await queryRunner.query(
			`CREATE UNIQUE INDEX "IDX_subscription_order_id" ON "subscription" USING btree ("order_id") WHERE (deleted_at IS NULL)`,
		);
		await queryRunner.query(
			`CREATE INDEX "IDX_subscription_user_id" ON "subscription" USING btree ("user_id") `,
		);
		await queryRunner.query(
			`CREATE INDEX "IDX_subscription_end_at" ON "subscription" USING btree ("end_at", "status") `,
		);
		await queryRunner.query(
			`CREATE UNIQUE INDEX "IDX_subscription_ref_code" ON "subscription" USING btree ("ref_code") WHERE (deleted_at IS NULL)`,
		);
	}
}
