import { expect, jest } from '@jest/globals';
import { QueryFailedError } from 'typeorm';
import type BrandEntity from '@/features/brand/brand.entity';
import {
	type BrandStatus,
	BrandStatusEnum,
	BrandTypeEnum,
} from '@/features/brand/brand.entity';
import {
	type BrandChangedPayload,
	registerBrandChangedHandler,
} from '@/features/brand/brand.hooks';
import {
	brandInputPayloads,
	brandOutputPayloads,
	getBrandEntityMock,
} from '@/features/brand/brand.mock';
import type { BrandQuery } from '@/features/brand/brand.repository';
import { BrandService } from '@/features/brand/brand.service';
import type { BrandValidator } from '@/features/brand/brand.validator';
import { BrandContentRepository } from '@/features/brand/brand-content.repository';
import {
	createMockRepository,
	setupTransactionMock,
	testServiceDelete,
	testServiceFindByFilter,
	testServiceFindById,
	testServiceRestore,
	testServiceUpdateStatus,
} from '@/tests/jest-service.setup';
import { mockId } from '@/tests/mocks/uuid.mock';

describe('BrandService', () => {
	beforeEach(() => {
		jest.restoreAllMocks();
	});

	const mockBrand = createMockRepository<BrandEntity, BrandQuery>();
	const serviceBrand = new BrandService(mockBrand.repository);

	it('should create entry inside transaction and save content', async () => {
		const entity = getBrandEntityMock();
		const createData = brandOutputPayloads.create;

		const { transaction } = setupTransactionMock(mockBrand.repository);

		mockBrand.repository.save.mockResolvedValue(entity);

		jest.spyOn(BrandContentRepository, 'saveContent').mockResolvedValue(
			undefined,
		);

		const result = await serviceBrand.create(createData);

		expect(transaction).toHaveBeenCalled();

		expect(mockBrand.repository.save).toHaveBeenCalledWith({
			name: createData.name,
			slug: createData.slug,
			brand_type: createData.brand_type,
		});

		expect(result).toBe(entity);
	});

	testServiceUpdateStatus<BrandEntity, BrandStatus>(
		serviceBrand,
		mockBrand.repository,
		{
			good: {
				from: BrandStatusEnum.INACTIVE,
				to: BrandStatusEnum.ACTIVE,
			},
			bad: undefined,
		},
	);

	it('updateOrder - success', async () => {
		const { transaction, manager } = setupTransactionMock();

		// The submitted ids must be a complete reordering of the active set
		// for this brand_type; `updateOrder` loads those rows and saves them
		// via the repository so each write is audited, then drops their cache.
		const activeBrands = [
			{ id: mockId(1), sort_order: 0 },
			{ id: mockId(2), sort_order: 0 },
		];

		const queryBuilder = {
			where: jest.fn().mockReturnThis(),
			andWhere: jest.fn().mockReturnThis(),
			getMany: jest
				.fn<() => Promise<unknown>>()
				.mockResolvedValue(activeBrands),
		};

		const brandRepository = {
			createQueryBuilder: jest.fn().mockReturnValue(queryBuilder),
			save: jest
				.fn<() => Promise<unknown>>()
				.mockResolvedValue(activeBrands),
		};

		manager.getRepository.mockReturnValue(brandRepository);

		await serviceBrand.updateOrder(BrandTypeEnum.PRODUCT, [
			mockId(1),
			mockId(2),
		]);

		expect(transaction).toHaveBeenCalled();
		expect(brandRepository.createQueryBuilder).toHaveBeenCalledWith(
			'brand',
		);
		expect(brandRepository.save).toHaveBeenCalled();
	});

	testServiceFindById<BrandEntity, BrandQuery>(mockBrand.query, serviceBrand);

	it('should find entity by slug', async () => {
		const entity = getBrandEntityMock();

		mockBrand.query.first.mockResolvedValue(entity);

		const result = await serviceBrand.findBySlug(
			entity.slug,
			entity.brand_type,
		);

		expect(mockBrand.query.first).toHaveBeenCalled();
		expect(result).toBe(entity);
	});

	testServiceFindByFilter<BrandEntity, BrandQuery, BrandValidator>(
		mockBrand.query,
		serviceBrand,
		brandInputPayloads.find,
	);

	/*
	 * A product page carries its brand's name, so a write that changes what that join reads is
	 * announced after it lands. A status change is not - no cached page reads it.
	 */
	it.each([
		['delete', () => serviceBrand.delete(mockId(1))],
		['restore', () => serviceBrand.restore(mockId(1))],
	])('announces the brand on %s', async (_name, write) => {
		mockBrand.query.delete.mockResolvedValue(1);
		mockBrand.query.restore.mockReturnThis();
		mockBrand.query.firstOrFail.mockResolvedValue({
			id: mockId(1),
		} as never);
		mockBrand.query.first.mockResolvedValue(null);

		const onChanged = jest.fn(async (_payload: BrandChangedPayload) => {});
		registerBrandChangedHandler(onChanged);

		await write().finally(() => registerBrandChangedHandler(null));

		expect(onChanged).toHaveBeenCalledWith({ ids: [mockId(1)] });
	});

	it('does not announce a status change', async () => {
		const onChanged = jest.fn(async (_payload: BrandChangedPayload) => {});
		registerBrandChangedHandler(onChanged);

		mockBrand.repository.save.mockResolvedValue({ id: mockId(1) } as never);

		await serviceBrand
			.update({ id: mockId(1) })
			.finally(() => registerBrandChangedHandler(null));

		expect(onChanged).not.toHaveBeenCalled();
	});

	testServiceDelete<BrandEntity, BrandQuery>(mockBrand.query, serviceBrand);

	testServiceRestore<BrandEntity, BrandQuery>(mockBrand.query, serviceBrand);

	describe('replace', () => {
		it('refuses to replace a brand with itself', async () => {
			const findById = jest.spyOn(serviceBrand, 'findById');

			await expect(
				serviceBrand.replace(mockId(1), mockId(1)),
			).rejects.toThrow('brand.error.replace_same');

			expect(findById).not.toHaveBeenCalled();
		});

		// The product pages carry the brand's name and are keyed apart from the product rows
		// `replaceEntity` re-points, so only the notification reaches them
		it('announces the replacement, which now owns the moved products', async () => {
			jest.spyOn(serviceBrand, 'findById')
				.mockResolvedValueOnce({
					...getBrandEntityMock(),
					id: mockId(2),
				})
				.mockResolvedValueOnce({
					...getBrandEntityMock(),
					id: mockId(3),
				});

			const softRemove = jest.fn(async (_entry: unknown) => undefined);

			setupTransactionMock({
				find: jest.fn(async () => []),
				save: jest.fn(),
				softRemove,
			});

			const onChanged = jest.fn(
				async (_payload: BrandChangedPayload) => {},
			);
			registerBrandChangedHandler(onChanged);

			await serviceBrand
				.replace(mockId(2), mockId(3))
				.finally(() => registerBrandChangedHandler(null));

			expect(softRemove).toHaveBeenCalledWith(
				expect.objectContaining({ id: mockId(2) }),
			);
			expect(onChanged).toHaveBeenCalledWith({ ids: [mockId(3)] });
		});

		// A unique index that covers deleted rows refuses to move a product already merged into
		// one the replacement holds, so it stays behind and the merge goes through
		it('leaves a clashing soft-deleted row on the replaced brand', async () => {
			jest.spyOn(serviceBrand, 'findById')
				.mockResolvedValueOnce({
					...getBrandEntityMock(),
					id: mockId(2),
				})
				.mockResolvedValueOnce({
					...getBrandEntityMock(),
					id: mockId(3),
				});

			const softRemove = jest.fn(async (_entry: unknown) => undefined);

			setupTransactionMock({
				find: jest.fn(async () => [
					{
						id: mockId(10),
						brand_id: mockId(2),
						deleted_at: new Date(),
					},
				]),
				// The live batch is an array; only the single deleted row clashes
				save: jest.fn(async (input: unknown) => {
					if (!Array.isArray(input)) {
						throw new QueryFailedError('update', [], {
							code: '23505',
						} as unknown as Error);
					}

					return input;
				}),
				softRemove,
			});

			await expect(
				serviceBrand.replace(mockId(2), mockId(3)),
			).resolves.toBeUndefined();

			expect(softRemove).toHaveBeenCalledWith(
				expect.objectContaining({ id: mockId(2) }),
			);
		});
	});
});
