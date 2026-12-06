import type { MigrationInterface, QueryRunner } from 'typeorm';

/*
 * The two indexes `StockReservationService.sumReserved` reads - see the notes on
 * `stock-reservation.entity.ts`, `order.entity.ts` and the method itself:
 *
 * - `IDX_stock_reservation_variant_id` widened to `(variant_id, order_id, quantity)`, so the sum
 *   is an index-only scan
 * - `IDX_order_deleted`, the soft-deleted orders alone, which the sum anti-joins against
 *
 * Hand-written: TypeORM does not compare an index's `where`. A plain `CREATE INDEX`, which blocks
 * writes to the table while it builds - see `1796447892258-product-listing-order-index.ts` for why
 * not `CONCURRENTLY`. `IDX_order_deleted` reads all of `order` but holds only its deleted rows.
 */
export class StockReservationSumIndexes1796540000000
	implements MigrationInterface
{
	name = 'StockReservationSumIndexes1796540000000';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.query(
			`DROP INDEX "public"."IDX_stock_reservation_variant_id"`,
		);
		await queryRunner.query(
			`CREATE INDEX "IDX_stock_reservation_variant_id" ON "public"."stock_reservation" ("variant_id", "order_id", "quantity")`,
		);
		await queryRunner.query(
			`CREATE INDEX IF NOT EXISTS "IDX_order_deleted" ON "public"."order" ("id") WHERE deleted_at IS NOT NULL`,
		);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.query(`DROP INDEX "public"."IDX_order_deleted"`);
		await queryRunner.query(
			`DROP INDEX "public"."IDX_stock_reservation_variant_id"`,
		);
		await queryRunner.query(
			`CREATE INDEX "IDX_stock_reservation_variant_id" ON "public"."stock_reservation" ("variant_id")`,
		);
	}
}
