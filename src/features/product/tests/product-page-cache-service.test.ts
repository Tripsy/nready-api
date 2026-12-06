import { expect, jest } from '@jest/globals';
import dataSource from '@/config/data-source.config';
import ProductEntity from '@/features/product/product.entity';
import { ProductPageCacheService } from '@/features/product/product-page-cache.service';
import { cacheProvider } from '@/providers/cache.provider';
import type { EntityId } from '@/shared/types/entity-id.type';
import { mockId } from '@/tests/mocks/uuid.mock';

/**
 * The product page is cached as built, so each row it joins from outside the product has to
 * resolve back to the pages that read it. The queries themselves run against Postgres only;
 * these pin which reference each method follows and that the result is one clean.
 */
describe('ProductPageCacheService', () => {
	beforeEach(() => {
		jest.restoreAllMocks();
	});

	const service = new ProductPageCacheService();

	const methods: [string, (ids: EntityId[]) => Promise<void>, string][] = [
		['forTerms', (ids) => service.forTerms(ids), 'product_tag'],
		[
			'forCategories',
			(ids) => service.forCategories(ids),
			'product_category',
		],
		['forBrands', (ids) => service.forBrands(ids), 'brand_id'],
		['forVariants', (ids) => service.forVariants(ids), 'product_variant'],
		[
			'forBundlesOf',
			(ids) => service.forBundlesOf(ids),
			'product_bundle_item',
		],
	];

	it.each(methods)(
		'%s cleans the pages it resolves in one pass',
		async (_name, clean, reference) => {
			const query = jest
				.spyOn(dataSource, 'query')
				.mockResolvedValue([
					{ product_id: mockId(20) },
					{ product_id: mockId(21) },
				]);
			const deleteByIdents = jest.spyOn(cacheProvider, 'deleteByIdents');

			await clean([mockId(5), mockId(6)]);

			expect(query).toHaveBeenCalledWith(
				expect.stringContaining(reference),
				[[mockId(5), mockId(6)]],
			);
			expect(deleteByIdents).toHaveBeenCalledTimes(1);
			expect(deleteByIdents).toHaveBeenCalledWith(ProductEntity.NAME, [
				mockId(20),
				mockId(21),
			]);
		},
	);

	it.each(methods)('%s resolves nothing for no ids', async (_name, clean) => {
		const query = jest.spyOn(dataSource, 'query');

		await clean([]);

		expect(query).not.toHaveBeenCalled();
	});

	it('forProducts cleans the pages themselves, with no query', async () => {
		const query = jest.spyOn(dataSource, 'query');
		const deleteByIdents = jest.spyOn(cacheProvider, 'deleteByIdents');

		await service.forProducts([mockId(5), mockId(6)]);

		expect(query).not.toHaveBeenCalled();
		expect(deleteByIdents).toHaveBeenCalledWith(ProductEntity.NAME, [
			mockId(5),
			mockId(6),
		]);
	});

	// A VAT rate reaches every gross price, so the whole keyspace goes in one pass
	it('forAll drops the whole product keyspace', async () => {
		const deleteByPattern = jest
			.spyOn(cacheProvider, 'deleteByPattern')
			.mockResolvedValue();

		await service.forAll();

		expect(deleteByPattern).toHaveBeenCalledWith(
			`${cacheProvider.buildKey(ProductEntity.NAME)}:*`,
		);
	});

	// A term is joined on every level of the page - each column has its own branch and index
	it('follows every column a term is joined through', async () => {
		const query = jest.spyOn(dataSource, 'query').mockResolvedValue([]);

		await service.forTerms([mockId(5)]);

		const sql = String(query.mock.calls[0][0]);

		for (const reference of [
			'product_attribute WHERE attribute_label_id',
			'product_attribute WHERE value_term_id',
			'attribute.attribute_label_id',
			'attribute.value_term_id',
			'product_option_group WHERE label_id',
			'answer.label_id',
			'product_bundle_group WHERE label_id',
			'product_tag WHERE tag_id',
		]) {
			expect(sql).toContain(reference);
		}
	});
});
