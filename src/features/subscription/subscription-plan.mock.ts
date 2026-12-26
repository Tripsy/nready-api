import SubscriptionPlanEntity, {
	SubscriptionIntervalUnitEnum,
	type SubscriptionPlanStatus,
	SubscriptionPlanStatusEnum,
} from '@/features/subscription/subscription-plan.entity';
import {
	OrderByEnum,
	SubscriptionPlanValidator,
} from '@/features/subscription/subscription-plan.validator';
import { createPastDate } from '@/helpers/date.helper';
import { OrderDirectionEnum } from '@/shared/abstracts/entity.abstract';
import { mockId } from '@/tests/mocks/uuid.mock';

// The plan validator reads the `subscription` namespace - a plan has no feature folder of its own
const subscriptionPlanValidator = new SubscriptionPlanValidator('subscription');

export function getSubscriptionPlanEntityMock(
	status: SubscriptionPlanStatus = SubscriptionPlanStatusEnum.ACTIVE,
): SubscriptionPlanEntity {
	return Object.assign(new SubscriptionPlanEntity(), {
		id: mockId(1),
		variant_id: mockId(2),
		interval_unit: SubscriptionIntervalUnitEnum.MONTH,
		interval_count: 1,
		grace_period: 2,
		retry_count: 3,
		retry_interval: 2,
		status: status,
		created_at: createPastDate(86400),
		updated_at: null,
		deleted_at: null,
	});
}

export const subscriptionPlanInputPayloads = {
	create: {
		variant_id: mockId(2),
		interval_unit: SubscriptionIntervalUnitEnum.MONTH,
		interval_count: 1,
		grace_period: 2,
		retry_count: 3,
		retry_interval: 2,
	},
	update: {
		id: mockId(1),
		interval_unit: SubscriptionIntervalUnitEnum.YEAR,
		interval_count: 1,
		grace_period: 2,
		retry_count: 5,
		retry_interval: 2,
	},
	statusUpdate: {
		id: mockId(1),
		status: SubscriptionPlanStatusEnum.INACTIVE,
	},
	find: {
		page: 1,
		limit: 10,
		order_by: OrderByEnum.ID,
		direction: OrderDirectionEnum.DESC,
		filter: {
			interval_unit: SubscriptionIntervalUnitEnum.MONTH,
			status: SubscriptionPlanStatusEnum.ACTIVE,
			term: 'NEWS',
			is_deleted: false,
		},
	},
};

export const subscriptionPlanOutputPayloads = {
	create: subscriptionPlanValidator.create.parse(
		subscriptionPlanInputPayloads.create,
	),
	update: subscriptionPlanValidator.update.parse(
		subscriptionPlanInputPayloads.update,
	),
	find: subscriptionPlanValidator.find.parse(
		subscriptionPlanInputPayloads.find,
	),
};
