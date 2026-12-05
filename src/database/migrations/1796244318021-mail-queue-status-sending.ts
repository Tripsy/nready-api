import type { MigrationInterface, QueryRunner } from 'typeorm';

/*
 * Adds the `sending` claim status. `ADD VALUE` runs inside the migration transaction on
 * Postgres 12+, but the new label cannot be used until that transaction commits - nothing here
 * uses it.
 *
 * Postgres cannot drop an enum label, so `down` rebuilds the type: rows caught mid-send go back
 * to `pending`, which the requeue sweeper picks up again.
 */
export class MailQueueStatusSending1796244318021 implements MigrationInterface {
	name = 'MailQueueStatusSending1796244318021';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.query(
			`ALTER TYPE "system"."mail_queue_status_enum" ADD VALUE IF NOT EXISTS 'sending' AFTER 'pending'`,
		);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.query(
			`UPDATE "system"."mail_queue" SET "status" = 'pending' WHERE "status" = 'sending'`,
		);
		await queryRunner.query(
			`ALTER TYPE "system"."mail_queue_status_enum" RENAME TO "mail_queue_status_enum_old"`,
		);
		await queryRunner.query(
			`CREATE TYPE "system"."mail_queue_status_enum" AS ENUM('pending', 'sent', 'error')`,
		);
		await queryRunner.query(
			`ALTER TABLE "system"."mail_queue" ALTER COLUMN "status" DROP DEFAULT`,
		);
		await queryRunner.query(
			`ALTER TABLE "system"."mail_queue" ALTER COLUMN "status" TYPE "system"."mail_queue_status_enum" USING "status"::"text"::"system"."mail_queue_status_enum"`,
		);
		await queryRunner.query(
			`ALTER TABLE "system"."mail_queue" ALTER COLUMN "status" SET DEFAULT 'pending'`,
		);
		await queryRunner.query(
			`DROP TYPE "system"."mail_queue_status_enum_old"`,
		);
	}
}
