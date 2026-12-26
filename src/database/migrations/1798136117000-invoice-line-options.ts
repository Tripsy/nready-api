import type { MigrationInterface, QueryRunner } from 'typeorm';

export class InvoiceLineOptions1798136117000 implements MigrationInterface {
	name = 'InvoiceLineOptions1798136117000';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.query(
			`ALTER TABLE "invoice_line" ADD "options" jsonb`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "invoice_line"."options" IS 'Options sold with the line, already inside unit_price'`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "invoice_line"."label" IS 'What is billed, as it read on the day'`,
		);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.query(
			`COMMENT ON COLUMN "invoice_line"."label" IS 'What is billed, as it read on the day - name plus any options'`,
		);
		await queryRunner.query(
			`COMMENT ON COLUMN "invoice_line"."options" IS 'Options sold with the line, already inside unit_price'`,
		);
		await queryRunner.query(
			`ALTER TABLE "invoice_line" DROP COLUMN "options"`,
		);
	}
}
