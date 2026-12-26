import type { MigrationInterface, QueryRunner } from 'typeorm';

/*
 * Replaces `subscription_plan.is_active` with a `status`: `draft` (a new plan, offered to nobody),
 * `active` (a confirmed order starts a subscription) and `inactive` (withdrawn from sale).
 *
 * A plan already stored keeps its meaning - `is_active` true becomes `active`, false `inactive`;
 * no existing plan is made a draft, since one was already being sold. `down` folds `draft` into
 * false, the only reading the boolean has for a plan that starts nothing.
 */
export class SubscriptionPlanStatus1796802929675 implements MigrationInterface {
	name = 'SubscriptionPlanStatus1796802929675';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.query(
			`CREATE TYPE "public"."subscription_plan_status_enum" AS ENUM('draft', 'active', 'inactive')`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription_plan" ADD "status" "public"."subscription_plan_status_enum" NOT NULL DEFAULT 'draft'`,
		);
		await queryRunner.query(
			`UPDATE "subscription_plan" SET "status" = CASE WHEN "is_active" THEN 'active'::"public"."subscription_plan_status_enum" ELSE 'inactive'::"public"."subscription_plan_status_enum" END`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription_plan" DROP COLUMN "is_active"`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "subscription_plan"."status" IS 'Whether ordering the variant starts a new subscription - \`active\` only'`,
		);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.query(
			`ALTER TABLE "subscription_plan" ADD "is_active" boolean NOT NULL DEFAULT true`,
		);
		await queryRunner.query(
			`UPDATE "subscription_plan" SET "is_active" = ("status" = 'active')`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "subscription_plan"."is_active" IS 'Whether ordering the variant starts a new subscription'`,
		);
		await queryRunner.query(
			`ALTER TABLE "subscription_plan" DROP COLUMN "status"`,
		);
		await queryRunner.query(
			`DROP TYPE "public"."subscription_plan_status_enum"`,
		);
	}
}
