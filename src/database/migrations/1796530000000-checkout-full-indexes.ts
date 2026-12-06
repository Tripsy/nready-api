import type { MigrationInterface, QueryRunner } from 'typeorm';

/*
 * `IDX_operational_record_cash_flow_id` and `IDX_shipping_line_unique` over every row instead of
 * `WHERE deleted_at IS NULL` - see the notes on `operational-record.entity.ts` and
 * `shipping-line.entity.ts`. Neither query that reads them carries the predicate (a `withDeleted`
 * lookup, a hard delete), so both scanned their table on every checkout.
 *
 * Hand-written: TypeORM does not compare an index's `where`, so `migration:generate` sees no
 * change. Creating a unique index fails if two rows share a key, soft-deleted ones included -
 * neither writer produces that (the first revives, the second only hard-deletes), but a database
 * edited by hand would need its duplicates resolved first.
 *
 * A plain `CREATE INDEX`, which blocks writes to the table while it builds - see
 * `1796447892258-product-listing-order-index.ts` for why not `CONCURRENTLY`.
 */
export class CheckoutFullIndexes1796530000000 implements MigrationInterface {
	name = 'CheckoutFullIndexes1796530000000';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.query(
			`DROP INDEX "public"."IDX_operational_record_cash_flow_id"`,
		);
		await queryRunner.query(
			`CREATE UNIQUE INDEX "IDX_operational_record_cash_flow_id" ON "public"."operational_record" ("cash_flow_id", "operational_record_type")`,
		);
		await queryRunner.query(
			`DROP INDEX "public"."IDX_shipping_line_unique"`,
		);
		await queryRunner.query(
			`CREATE UNIQUE INDEX "IDX_shipping_line_unique" ON "public"."shipping_line" ("shipping_id", "variant_id")`,
		);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.query(
			`DROP INDEX "public"."IDX_shipping_line_unique"`,
		);
		await queryRunner.query(
			`CREATE UNIQUE INDEX "IDX_shipping_line_unique" ON "public"."shipping_line" ("shipping_id", "variant_id") WHERE deleted_at IS NULL`,
		);
		await queryRunner.query(
			`DROP INDEX "public"."IDX_operational_record_cash_flow_id"`,
		);
		await queryRunner.query(
			`CREATE UNIQUE INDEX "IDX_operational_record_cash_flow_id" ON "public"."operational_record" ("cash_flow_id", "operational_record_type") WHERE deleted_at IS NULL`,
		);
	}
}
