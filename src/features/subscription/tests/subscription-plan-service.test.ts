import { expect, jest } from '@jest/globals';
import { type EntityManager, In, QueryFailedError } from 'typeorm';
import dataSource from '@/config/data-source.config';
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

/** `assertVariantExists` reads the variant through the data source, never initialized under `test`. */
function mockVariantExists(exists: boolean) {
	jest.spyOn(dataSource, 'getRepository').mockReturnValue({
		exists: async () => exists,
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
			mockVariantExists(true);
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
			mockVariantExists(false);

			await expect(
				service.create(subscriptionPlanOutputPayloads.create),
			).rejects.toThrow('subscription.error.variant_not_found');
			expect(mockPlan.repository.save).not.toHaveBeenCalled();
		});

		it('refuses a variant that already has a live plan', async () => {
			mockVariantExists(true);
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
			mockVariantExists(true);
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
	});

	describe('restore', () => {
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
	});

	describe('findByVariantIds', () => {
		function managerReturning(plans: SubscriptionPlanEntity[]) {
			const find = jest.fn(async (_options: unknown) => plans);

			return {
				find: find,
				manager: {
					getRepository: () => ({ find: find }),
				} as unknown as EntityManager,
			};
		}

		it('asks for the given statuses only, keyed by variant', async () => {
			const plan = getSubscriptionPlanEntityMock();
			const { find, manager } = managerReturning([plan]);

			const result = await service.findByVariantIds(
				[plan.variant_id],
				[SubscriptionPlanStatusEnum.ACTIVE],
				manager,
			);

			expect(find).toHaveBeenCalledWith({
				where: {
					variant_id: In([plan.variant_id]),
					status: In([SubscriptionPlanStatusEnum.ACTIVE]),
				},
			});
			expect(result.get(plan.variant_id)).toBe(plan);
		});

		it('reads nothing for no variants', async () => {
			const { find, manager } = managerReturning([]);

			const result = await service.findByVariantIds(
				[],
				[SubscriptionPlanStatusEnum.ACTIVE],
				manager,
			);

			expect(find).not.toHaveBeenCalled();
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
