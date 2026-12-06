import dataSource from '@/config/data-source.config';
import ProductEntity from '@/features/product/product.entity';
import { cacheProvider } from '@/providers/cache.provider';
import { cleanEntityCacheMany } from '@/shared/abstracts/service.abstract';
import type { EntityId } from '@/shared/types/entity-id.type';

/**
 * Drops the cached product pages (`product:<id>:<language>:public-read`) that read a row the
 * product does not own.
 *
 * The page is stored as built, wording, images and gross prices included, so a term, a category,
 * a brand, an image, a VAT rate or a bundle's component that changes leaves it stale with no product row written - and only a product write
 * cleans a product key. Each method resolves the products that reference what changed, then
 * cleans them in one pass over the `product` keyspace however many there are. Applying the joined
 * data at read time instead would mean parsing the stored text on the hottest read.
 *
 * Every query skips `deleted_at` on the reference: cleaning a page that no longer names the row
 * costs a rebuild, missing one that still does serves it stale.
 */
export class ProductPageCacheService {
	private async clean(sql: string, parameters: unknown[]): Promise<void> {
		const rows: { product_id: EntityId }[] = await dataSource.query(
			sql,
			parameters,
		);

		await cleanEntityCacheMany(
			ProductEntity,
			rows.map((row) => row.product_id),
		);
	}

	/**
	 * Every place a product page joins term wording: attribute labels and values on both scopes,
	 * option prompts and answers, bundle choice prompts, tags. One branch per column, so each is
	 * answered by its own index - an `OR` across two columns is not.
	 *
	 * The wide one: a value like `black` may sit on thousands of products, all cleaned in the
	 * single pass.
	 */
	public async forTerms(termIds: EntityId[]): Promise<void> {
		if (termIds.length === 0) {
			return;
		}

		await this.clean(
			`SELECT product_id FROM product_attribute WHERE attribute_label_id = ANY($1::uuid[])
			UNION SELECT product_id FROM product_attribute WHERE value_term_id = ANY($1::uuid[])
			UNION SELECT variant.product_id FROM product_variant_attribute attribute
				JOIN product_variant variant ON variant.id = attribute.variant_id
				WHERE attribute.attribute_label_id = ANY($1::uuid[])
			UNION SELECT variant.product_id FROM product_variant_attribute attribute
				JOIN product_variant variant ON variant.id = attribute.variant_id
				WHERE attribute.value_term_id = ANY($1::uuid[])
			UNION SELECT product_id FROM product_option_group WHERE label_id = ANY($1::uuid[])
			UNION SELECT option_group.product_id FROM product_option answer
				JOIN product_option_group option_group ON option_group.id = answer.option_group_id
				WHERE answer.label_id = ANY($1::uuid[])
			UNION SELECT product_id FROM product_bundle_group WHERE label_id = ANY($1::uuid[])
			UNION SELECT product_id FROM product_tag WHERE tag_id = ANY($1::uuid[])`,
			[termIds],
		);
	}

	/** The products linked to any of the categories - a page names its own categories. */
	public async forCategories(categoryIds: EntityId[]): Promise<void> {
		if (categoryIds.length === 0) {
			return;
		}

		await this.clean(
			`SELECT DISTINCT product_id FROM product_category
			WHERE category_id = ANY($1::uuid[]) AND deleted_at IS NULL`,
			[categoryIds],
		);
	}

	/** The products of any of the brands - a page carries its brand's name. */
	public async forBrands(brandIds: EntityId[]): Promise<void> {
		if (brandIds.length === 0) {
			return;
		}

		await this.clean(
			`SELECT id AS product_id FROM product WHERE brand_id = ANY($1::uuid[])`,
			[brandIds],
		);
	}

	/**
	 * The products whose own gallery changed - the page is keyed by the product id already, so
	 * there is nothing to resolve.
	 */
	public async forProducts(productIds: EntityId[]): Promise<void> {
		await cleanEntityCacheMany(ProductEntity, productIds);
	}

	/** The products owning any of the variants - a page carries each variant's gallery. */
	public async forVariants(variantIds: EntityId[]): Promise<void> {
		if (variantIds.length === 0) {
			return;
		}

		await this.clean(
			`SELECT DISTINCT product_id FROM product_variant WHERE id = ANY($1::uuid[])`,
			[variantIds],
		);
	}

	/**
	 * Every cached product read, in one pass over the `product` keyspace.
	 *
	 * For a change no reference narrows: a VAT rate is resolved per category for the whole
	 * catalog, so every page with a gross price on it - and the short-TTL listing - may be off.
	 * Rare (an editor action on a dated table), and a full pass is what keeps it correct.
	 */
	public async forAll(): Promise<void> {
		if (!ProductEntity.HAS_CACHE) {
			return;
		}

		await cacheProvider.deleteByPattern(
			`${cacheProvider.buildKey(ProductEntity.NAME)}:*`,
		);
	}

	/**
	 * The bundles composed of any of the products' variants. A bundle's page shows each
	 * component's product label, SKU and prices, read from the component's own rows - so a write
	 * to the component product leaves the bundle's page stale. Not transitive: a bundle cannot
	 * contain another bundle.
	 */
	public async forBundlesOf(productIds: EntityId[]): Promise<void> {
		if (productIds.length === 0) {
			return;
		}

		await this.clean(
			`SELECT DISTINCT item.product_id FROM product_bundle_item item
			JOIN product_variant variant ON variant.id = item.variant_id
			WHERE variant.product_id = ANY($1::uuid[])`,
			[productIds],
		);
	}
}

export const productPageCacheService = new ProductPageCacheService();
