import type { MigrationInterface, QueryRunner } from 'typeorm';

/*
 * The storefront listing's order - see `IDX_product_created_at_id` on `product.entity.ts`.
 *
 * A plain `CREATE INDEX`, which blocks writes to `product` while it builds: milliseconds at tens
 * of thousands of rows. `CONCURRENTLY` cannot run inside a transaction, and `pnpm run
 * migration:run` wraps every pending migration in one, which refuses a per-migration opt-out.
 * Against a catalog large enough for the lock to matter, build the index `CONCURRENTLY` by hand
 * first - the `IF NOT EXISTS` then makes this a no-op.
 */
export class ProductListingOrderIndex1796447892258
	implements MigrationInterface
{
	name = 'ProductListingOrderIndex1796447892258';

	public async up(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.query(
			`CREATE INDEX IF NOT EXISTS "IDX_product_created_at_id" ON "public"."product" ("created_at", "id")`,
		);
	}

	public async down(queryRunner: QueryRunner): Promise<void> {
		await queryRunner.query(
			`DROP INDEX "public"."IDX_product_created_at_id"`,
		);
	}
}
