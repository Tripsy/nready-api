import { jest } from '@jest/globals';
import { SubscriptionPlanStatusEnum } from '@/features/subscription/subscription-plan.entity';
import { subscriptionPlanInputPayloads } from '@/features/subscription/subscription-plan.mock';
import {
	SUBSCRIPTION_COUNT_MAX,
	SubscriptionPlanValidator,
} from '@/features/subscription/subscription-plan.validator';
import { withDebugValidated } from '@/tests/jest-validator.setup';
import { mockId } from '@/tests/mocks/uuid.mock';

beforeEach(() => {
	jest.restoreAllMocks();
});

const subscriptionPlanValidator = new SubscriptionPlanValidator('subscription');

type ValidatorMethod = keyof Pick<
	typeof subscriptionPlanValidator,
	'create' | 'update' | 'statusUpdate' | 'find'
>;

const listSchemas: ValidatorMethod[] = [
	'create',
	'update',
	'statusUpdate',
	'find',
];

describe('SubscriptionPlanValidator', () => {
	listSchemas.forEach((name) => {
		it(`${name}() accepts valid payload`, () => {
			const validated = subscriptionPlanValidator[name].safeParse(
				subscriptionPlanInputPayloads[name],
			);

			withDebugValidated(() => {
				expect(validated.success).toBe(true);
			}, validated);
		});
	});

	// The status moves through its own route, where the transition is checked
	it('create() drops a status sent with the terms', () => {
		const validated = subscriptionPlanValidator.create.safeParse({
			...subscriptionPlanInputPayloads.create,
			status: SubscriptionPlanStatusEnum.ACTIVE,
		});

		withDebugValidated(() => {
			expect(validated.success).toBe(true);
			expect(validated.data).not.toHaveProperty('status');
		}, validated);
	});

	it('update() refuses a payload carrying only a status', () => {
		const validated = subscriptionPlanValidator.update.safeParse({
			id: mockId(1),
			status: SubscriptionPlanStatusEnum.ACTIVE,
		});

		expect(validated.success).toBe(false);
	});

	it('update() refuses a payload carrying only the id', () => {
		const validated = subscriptionPlanValidator.update.safeParse({
			id: mockId(1),
		});

		expect(validated.success).toBe(false);
	});

	it('statusUpdate() refuses an unknown status', () => {
		const validated = subscriptionPlanValidator.statusUpdate.safeParse({
			id: mockId(1),
			status: 'archived',
		});

		expect(validated.success).toBe(false);
	});

	it('find() refuses an unknown status filter', () => {
		const validated = subscriptionPlanValidator.find.safeParse({
			...subscriptionPlanInputPayloads.find,
			filter: { status: 'archived' },
		});

		expect(validated.success).toBe(false);
	});

	// Zero is a real setting for grace and retries, never for the period or the wait between attempts
	it.each([
		['interval_count', 0, false],
		['retry_interval', 0, false],
		['grace_period', 0, true],
		['retry_count', 0, true],
		['interval_count', SUBSCRIPTION_COUNT_MAX, true],
		['interval_count', SUBSCRIPTION_COUNT_MAX + 1, false],
		['grace_period', 1.5, false],
	])('create() with %s = %p passes: %p', (field, value, expected) => {
		const validated = subscriptionPlanValidator.create.safeParse({
			...subscriptionPlanInputPayloads.create,
			[field]: value,
		});

		withDebugValidated(() => {
			expect(validated.success).toBe(expected);
		}, validated);
	});
});
