import { expect, jest } from '@jest/globals';
import type { EntityTarget, ObjectLiteral } from 'typeorm';
import ClientEntity from '@/features/client/client.entity';
import { documentSeriesService } from '@/features/document-series/document-series.service';
import OrderEntity, { OrderStatusEnum } from '@/features/order/order.entity';
import { orderService } from '@/features/order/order.service';
import OrderLineEntity from '@/features/order/order-line.entity';
import SubscriptionEntity, {
	SubscriptionStatusEnum,
} from '@/features/subscription/subscription.entity';
import type { SubscriptionQuery } from '@/features/subscription/subscription.repository';
import { SubscriptionService } from '@/features/subscription/subscription.service';
import type { SubscriptionValidator } from '@/features/subscription/subscription.validator';
import type SubscriptionEvidenceEntity from '@/features/subscription/subscription-evidence.entity';
import type { SubscriptionEvidenceQuery } from '@/features/subscription/subscription-evidence.repository';
import {
	type SubscriptionPlanStatus,
	SubscriptionPlanStatusEnum,
} from '@/features/subscription/subscription-plan.entity';
import { getSubscriptionPlanEntityMock } from '@/features/subscription/subscription-plan.mock';
import { subscriptionPlanService } from '@/features/subscription/subscription-plan.service';
import type { ValidatorOutput } from '@/shared/types/mock.type';
import {
	createMockRepository,
	setupTransactionMock,
} from '@/tests/jest-service.setup';
import { mockId } from '@/tests/mocks/uuid.mock';

const line = {
	id: mockId(10),
	order_id: mockId(11),
	variant_id: mockId(2),
} as OrderLineEntity;

const order = {
	id: mockId(11),
	client_id: mockId(12),
	status: OrderStatusEnum.CONFIRMED,
} as OrderEntity;

/**
 * One stub per table the start paths read: the line, the locked order, the live subscriptions of
 * the line (none) and the client behind the order.
 */
function arrangeTransaction() {
	const { manager } = setupTransactionMock();
	const stubs = new Map<EntityTarget<ObjectLiteral>, object>([
		[
			OrderLineEntity,
			{ findOne: async () => line, find: async () => [line] },
		],
		[OrderEntity, { findOne: async () => order }],
		[SubscriptionEntity, { find: async () => [] }],
		[ClientEntity, { findOne: async () => ({ user_id: mockId(13) }) }],
	]);

	manager.getRepository.mockImplementation((entity: unknown) =>
		stubs.get(entity as EntityTarget<ObjectLiteral>),
	);
}

describe('SubscriptionService', () => {
	beforeEach(() => {
		jest.restoreAllMocks();
	});

	const mockSubscription = createMockRepository<
		SubscriptionEntity,
		SubscriptionQuery
	>();
	const mockEvidence = createMockRepository<
		SubscriptionEvidenceEntity,
		SubscriptionEvidenceQuery
	>();

	const service = new SubscriptionService(
		mockSubscription.repository,
		mockEvidence.repository,
		subscriptionPlanService,
		documentSeriesService,
	);

	const createData = {
		order_line_id: line.id,
	} as ValidatorOutput<SubscriptionValidator, 'create'>;

	/** The plan the variant holds, whatever statuses the caller asked for. */
	function arrangePlan(status: SubscriptionPlanStatus) {
		const plan = getSubscriptionPlanEntityMock(status);

		return {
			plan: plan,
			findByVariantIds: jest
				.spyOn(subscriptionPlanService, 'findByVariantIds')
				.mockImplementation(async (_ids, statuses) =>
					statuses.includes(status)
						? new Map([[plan.variant_id, plan]])
						: new Map(),
				),
		};
	}

	describe('findBillable', () => {
		const subscription = {
			id: mockId(1),
			order_id: mockId(11),
			order_line_id: mockId(10),
			ref_code: 'S',
			ref_number: 11,
			status: SubscriptionStatusEnum.ACTIVE,
			price: 120,
			quantity: 1,
			vat_rate: 21,
			interval_unit: 'year',
			interval_count: 1,
			current_period_end: new Date('2027-12-24T12:00:00Z'),
		} as unknown as SubscriptionEntity;

		const sold = {
			...line,
			label: 'Support plan',
			price: 120,
			options: [
				{ label: 'Priority support', price_delta: 49, currency: 'EUR' },
			],
		};

		const billableLine = async (
			changes: Partial<SubscriptionEntity>,
			lines: object[],
		) => {
			mockSubscription.query.first.mockResolvedValue({
				...subscription,
				...changes,
			} as SubscriptionEntity);
			jest.spyOn(orderService, 'getLines').mockResolvedValue(
				lines as Awaited<ReturnType<typeof orderService.getLines>>,
			);

			return (await service.findBillable(mockId(1)))?.lines[0];
		};

		it('names the product and the options it renews with', async () => {
			await expect(billableLine({}, [sold])).resolves.toMatchObject({
				label: 'subscription.label.renewal_product',
				unit_price: 120,
				options: [{ label: 'Priority support', price_delta: 49 }],
			});
		});

		it('leaves the amounts out when the price was edited', async () => {
			const billed = await billableLine({ price: 100 }, [sold]);

			expect(billed?.options).toEqual([
				{ label: 'Priority support', price_delta: null },
			]);
		});

		it('falls back to the reference when its order line is gone', async () => {
			await expect(billableLine({}, [])).resolves.toMatchObject({
				label: 'subscription.label.renewal',
				options: null,
			});
		});
	});

	describe('create - by hand', () => {
		// A draft is read like any other plan, so it answers for itself rather than as missing
		it('refuses a draft plan', async () => {
			arrangeTransaction();
			arrangePlan(SubscriptionPlanStatusEnum.DRAFT);
			const startWithin = jest.spyOn(service, 'startWithin');

			await expect(service.create(createData)).rejects.toThrow(
				'subscription.error.plan_draft',
			);
			expect(startWithin).not.toHaveBeenCalled();
		});

		// Making an exception for a withdrawn plan is the point of starting one by hand
		it.each([
			SubscriptionPlanStatusEnum.ACTIVE,
			SubscriptionPlanStatusEnum.INACTIVE,
		])('starts from an %s plan', async (status) => {
			arrangeTransaction();
			const { plan } = arrangePlan(status);
			const started = { id: mockId(20) } as SubscriptionEntity;
			const startWithin = jest
				.spyOn(service, 'startWithin')
				.mockResolvedValue(started);

			await expect(service.create(createData)).resolves.toBe(started);
			expect(startWithin).toHaveBeenCalledWith(
				expect.anything(),
				expect.objectContaining({
					line: line,
					plan: plan,
					userId: mockId(13),
				}),
			);
		});

		it('refuses a variant with no plan', async () => {
			arrangeTransaction();
			jest.spyOn(
				subscriptionPlanService,
				'findByVariantIds',
			).mockResolvedValue(new Map());

			await expect(service.create(createData)).rejects.toThrow(
				'subscription.error.no_plan',
			);
		});
	});

	describe('startForOrder - on confirm', () => {
		it('asks for active plans only', async () => {
			arrangeTransaction();
			const { findByVariantIds } = arrangePlan(
				SubscriptionPlanStatusEnum.ACTIVE,
			);
			jest.spyOn(service, 'startWithin').mockResolvedValue({
				id: mockId(20),
			} as SubscriptionEntity);

			const started = await service.startForOrder(order.id);

			expect(findByVariantIds).toHaveBeenCalledWith(
				[line.variant_id],
				[SubscriptionPlanStatusEnum.ACTIVE],
				expect.anything(),
			);
			expect(started).toHaveLength(1);
		});

		it.each([
			SubscriptionPlanStatusEnum.DRAFT,
			SubscriptionPlanStatusEnum.INACTIVE,
		])('starts nothing on an %s plan', async (status) => {
			arrangeTransaction();
			arrangePlan(status);
			const startWithin = jest.spyOn(service, 'startWithin');

			await expect(service.startForOrder(order.id)).resolves.toEqual([]);
			expect(startWithin).not.toHaveBeenCalled();
		});
	});
});
