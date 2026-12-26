import { expect, jest } from '@jest/globals';
import { type EntityManager, QueryFailedError } from 'typeorm';
import dataSource from '@/config/data-source.config';
import {
	type ProductType,
	ProductTypeEnum,
} from '@/features/product/product.entity';
import SubscriptionPlanEntity, {
	type SubscriptionPlanStatus,
	SubscriptionPlanStatusEnum,
} from '@/features/subscription/subscription-plan.entity';
import {
	getSubscriptionPlanEntityMock,
	subscriptionPlanOutputPayloads,
} from '@/features/subscription/subscription-plan.mock';
import type { SubscriptionPlanQuery } from '@/features/subscription/subscription-plan.repository';
import { SubscriptionPlanService } from '@/features/subscription/subscription-plan.service';
import type { SubscriptionPlanValidator } from '@/features/subscription/subscription-plan.validator';
import {
	createMockRepository,
	testServiceDelete,
	testServiceFindByFilter,
	testServiceFindById,
	testServiceRestore,
	testServiceUpdateStatus,
} from '@/tests/jest-service.setup';
import { mockId } from '@/tests/mocks/uuid.mock';

/**
 * `assertVariantSubscribable` reads the variant and its product's type through the data source,
 * never initialized under `test`. `null` stands for a variant that does not exist.
 */
function mockVariant(type: ProductType | null) {
	jest.spyOn(dataSource, 'getRepository').mockReturnValue({
		findOne: async () =>
			type === null
				? null
				: { id: mockId(2), product: { id: mockId(3), type: type } },
	} as never);
}

describe('SubscriptionPlanService', () => {
	beforeEach(() => {
		jest.restoreAllMocks();
	});

	const mockPlan = createMockRepository<
		SubscriptionPlanEntity,
		SubscriptionPlanQuery
	>();

	const service = new SubscriptionPlanService(mockPlan.repository);

	describe('create', () => {
		// Offered only once set up, through the status route
		it('stores a new plan as a draft', async () => {
			mockVariant(ProductTypeEnum.DIGITAL);
			mockPlan.query.first.mockResolvedValue(null);
			mockPlan.repository.save.mockImplementation(
				(async (entry: SubscriptionPlanEntity) => entry) as never,
			);

			const result = await service.create(
				subscriptionPlanOutputPayloads.create,
			);

			expect(result).toMatchObject({
				variant_id: subscriptionPlanOutputPayloads.create.variant_id,
				status: SubscriptionPlanStatusEnum.DRAFT,
			});
		});

		it('refuses a variant that does not exist', async () => {
			mockVariant(null);

			await expect(
				service.create(subscriptionPlanOutputPayloads.create),
			).rejects.toThrow('subscription.error.variant_not_found');
			expect(mockPlan.repository.save).not.toHaveBeenCalled();
		});

		it.each([ProductTypeEnum.DIGITAL, ProductTypeEnum.SERVICE])(
			'accepts a variant of a %s product',
			async (type) => {
				mockVariant(type);
				mockPlan.query.first.mockResolvedValue(null);
				mockPlan.repository.save.mockImplementation(
					(async (entry: SubscriptionPlanEntity) => entry) as never,
				);

				await expect(
					service.create(subscriptionPlanOutputPayloads.create),
				).resolves.toBeDefined();
			},
		);

		// A renewal bills the period and ships nothing
		it('refuses a variant of a physical product', async () => {
			mockVariant(ProductTypeEnum.PHYSICAL);

			await expect(
				service.create(subscriptionPlanOutputPayloads.create),
			).rejects.toThrow('subscription.error.variant_physical');
			expect(mockPlan.repository.save).not.toHaveBeenCalled();
		});

		it('refuses a variant that already has a live plan', async () => {
			mockVariant(ProductTypeEnum.DIGITAL);
			mockPlan.query.first.mockResolvedValue(
				getSubscriptionPlanEntityMock(),
			);

			await expect(
				service.create(subscriptionPlanOutputPayloads.create),
			).rejects.toThrow('subscription.error.plan_already_exists');
			expect(mockPlan.repository.save).not.toHaveBeenCalled();
		});

		// Two requests can both pass the check; the partial unique index settles it
		it('answers a unique violation from a race with the same 409', async () => {
			mockVariant(ProductTypeEnum.DIGITAL);
			mockPlan.query.first.mockResolvedValue(null);
			mockPlan.repository.save.mockRejectedValue(
				new QueryFailedError('INSERT', [], { code: '23505' } as never),
			);

			await expect(
				service.create(subscriptionPlanOutputPayloads.create),
			).rejects.toThrow('subscription.error.plan_already_exists');
		});
	});

	describe('updateData', () => {
		it('applies the terms and leaves the status alone', async () => {
			const entry = getSubscriptionPlanEntityMock(
				SubscriptionPlanStatusEnum.INACTIVE,
			);
			mockPlan.repository.save.mockImplementation(
				(async (saved: SubscriptionPlanEntity) => saved) as never,
			);

			const result = await service.updateData(entry, {
				...subscriptionPlanOutputPayloads.update,
				// Not in the update schema - stands for a caller passing it anyway
				status: SubscriptionPlanStatusEnum.ACTIVE,
			} as typeof subscriptionPlanOutputPayloads.update);

			expect(result).toMatchObject({
				interval_unit:
					subscriptionPlanOutputPayloads.update.interval_unit,
				retry_count: subscriptionPlanOutputPayloads.update.retry_count,
				status: SubscriptionPlanStatusEnum.INACTIVE,
			});
		});
	});

	describe('updateStatus', () => {
		beforeEach(() => {
			mockVariant(ProductTypeEnum.DIGITAL);
		});

		testServiceUpdateStatus<SubscriptionPlanEntity, SubscriptionPlanStatus>(
			service,
			mockPlan.repository,
			{
				good: {
					from: SubscriptionPlanStatusEnum.DRAFT,
					to: SubscriptionPlanStatusEnum.ACTIVE,
				},
				bad: {
					from: SubscriptionPlanStatusEnum.ACTIVE,
					to: SubscriptionPlanStatusEnum.DRAFT,
				},
			},
		);

		// A plan never goes back to draft, and is offered before it can be withdrawn
		it.each([
			['draft', 'active', true],
			['draft', 'inactive', false],
			['active', 'inactive', true],
			['active', 'draft', false],
			['inactive', 'active', true],
			['inactive', 'draft', false],
		] as const)('%s -> %s allowed: %p', async (from, to, allowed) => {
			const entry = getSubscriptionPlanEntityMock(from);
			mockPlan.repository.save.mockResolvedValue(entry);

			const move = service.updateStatus(entry, to);

			if (allowed) {
				await expect(move).resolves.toBeUndefined();
				expect(entry.status).toBe(to);
				expect(mockPlan.repository.save).toHaveBeenCalledWith(entry);
			} else {
				await expect(move).rejects.toThrow(
					'shared.error.status_update_not_allowed',
				);
				expect(entry.status).toBe(from);
				expect(mockPlan.repository.save).not.toHaveBeenCalled();
			}
		});

		// The product's type may have changed since the plan was made
		it('refuses to offer a plan whose product is now physical', async () => {
			mockVariant(ProductTypeEnum.PHYSICAL);
			const entry = getSubscriptionPlanEntityMock(
				SubscriptionPlanStatusEnum.INACTIVE,
			);

			await expect(
				service.updateStatus(entry, SubscriptionPlanStatusEnum.ACTIVE),
			).rejects.toThrow('subscription.error.variant_physical');
			expect(entry.status).toBe(SubscriptionPlanStatusEnum.INACTIVE);
			expect(mockPlan.repository.save).not.toHaveBeenCalled();
		});

		it('withdraws a plan whatever its product is', async () => {
			mockVariant(ProductTypeEnum.PHYSICAL);
			const entry = getSubscriptionPlanEntityMock();
			mockPlan.repository.save.mockResolvedValue(entry);

			await expect(
				service.updateStatus(
					entry,
					SubscriptionPlanStatusEnum.INACTIVE,
				),
			).resolves.toBeUndefined();
		});
	});

	describe('restore', () => {
		beforeEach(() => {
			mockVariant(ProductTypeEnum.DIGITAL);
		});

		testServiceRestore<SubscriptionPlanEntity, SubscriptionPlanQuery>(
			mockPlan.query,
			service,
			getSubscriptionPlanEntityMock(),
		);

		// The partial index freed the variant when the plan was deleted
		it('refuses when another live plan took the variant meanwhile', async () => {
			mockPlan.query.firstOrFail.mockResolvedValue(
				getSubscriptionPlanEntityMock(),
			);
			mockPlan.query.first.mockResolvedValue(
				Object.assign(getSubscriptionPlanEntityMock(), {
					id: mockId(9),
				}),
			);

			await expect(service.restore(mockId(1))).rejects.toThrow(
				'subscription.error.plan_already_exists',
			);
			expect(mockPlan.query.restore).not.toHaveBeenCalled();
		});

		it('refuses a plan whose product is now physical', async () => {
			mockVariant(ProductTypeEnum.PHYSICAL);
			mockPlan.query.firstOrFail.mockResolvedValue(
				getSubscriptionPlanEntityMock(),
			);

			await expect(service.restore(mockId(1))).rejects.toThrow(
				'subscription.error.variant_physical',
			);
			expect(mockPlan.query.restore).not.toHaveBeenCalled();
		});
	});

	describe('findByVariantIds', () => {
		function managerReturning(plans: SubscriptionPlanEntity[]) {
			const builder = {
				innerJoin: jest.fn((..._args: unknown[]) => builder),
				where: jest.fn((..._args: unknown[]) => builder),
				andWhere: jest.fn((..._args: unknown[]) => builder),
				getMany: jest.fn(async () => plans),
			};

			return {
				builder: builder,
				manager: {
					getRepository: () => ({
						createQueryBuilder: () => builder,
					}),
				} as unknown as EntityManager,
			};
		}

		it('asks for the given statuses only, keyed by variant', async () => {
			const plan = getSubscriptionPlanEntityMock();
			const { builder, manager } = managerReturning([plan]);

			const result = await service.findByVariantIds(
				[plan.variant_id],
				[SubscriptionPlanStatusEnum.ACTIVE],
				manager,
			);

			expect(builder.where).toHaveBeenCalledWith(
				'plan.variant_id IN (:...variantIds)',
				{ variantIds: [plan.variant_id] },
			);
			expect(builder.andWhere).toHaveBeenCalledWith(
				'plan.status IN (:...statuses)',
				{ statuses: [SubscriptionPlanStatusEnum.ACTIVE] },
			);
			expect(result.get(plan.variant_id)).toBe(plan);
		});

		// A product switched to physical after its plan was made starts nothing new
		it('leaves out the plans of physical products', async () => {
			const { builder, manager } = managerReturning([]);

			await service.findByVariantIds(
				[mockId(2)],
				[SubscriptionPlanStatusEnum.ACTIVE],
				manager,
			);

			expect(builder.andWhere).toHaveBeenCalledWith(
				'product.type != :physical',
				{ physical: ProductTypeEnum.PHYSICAL },
			);
		});

		it('reads nothing for no variants', async () => {
			const { builder, manager } = managerReturning([]);

			const result = await service.findByVariantIds(
				[],
				[SubscriptionPlanStatusEnum.ACTIVE],
				manager,
			);

			expect(builder.getMany).not.toHaveBeenCalled();
			expect(result.size).toBe(0);
		});
	});

	describe('findByFilter', () => {
		testServiceFindByFilter<
			SubscriptionPlanEntity,
			SubscriptionPlanQuery,
			SubscriptionPlanValidator
		>(mockPlan.query, service, subscriptionPlanOutputPayloads.find);

		it('filters on the status', async () => {
			mockPlan.query.all.mockResolvedValue([[], 0]);

			await service.findByFilter(
				subscriptionPlanOutputPayloads.find,
				false,
			);

			expect(mockPlan.query.filterBy).toHaveBeenCalledWith(
				'subscription_plan.status',
				SubscriptionPlanStatusEnum.ACTIVE,
			);
		});
	});

	testServiceFindById<SubscriptionPlanEntity, SubscriptionPlanQuery>(
		mockPlan.query,
		service,
	);

	testServiceDelete<SubscriptionPlanEntity, SubscriptionPlanQuery>(
		mockPlan.query,
		service,
	);
});
