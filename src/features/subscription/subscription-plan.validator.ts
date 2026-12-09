import { z } from 'zod';
import { Configuration } from '@/config/settings.config';
import {
	SubscriptionIntervalUnitEnum,
	SubscriptionPlanStatusEnum,
} from '@/features/subscription/subscription-plan.entity';
import { hasAtLeastOneValue } from '@/helpers/objects.helper';
import { OrderDirectionEnum } from '@/shared/abstracts/entity.abstract';
import {
	BaseValidator,
	sharedValidatorMessages,
} from '@/shared/abstracts/validator.abstract';

/**
 * What an update may change. Not `variant_id`: a plan is the terms a variant is sold under, and
 * the subscriptions already started name the plan - moving it to another variant would rewrite
 * what they were bought as.
 */
export const paramsUpdateList: string[] = [
	'interval_unit',
	'interval_count',
	'grace_period',
	'retry_count',
	'retry_interval',
];

export const OrderByEnum = {
	ID: 'id',
	INTERVAL_UNIT: 'interval_unit',
	STATUS: 'status',
	CREATED_AT: 'created_at',
} as const;

// `smallint` columns; a period or a wait past this is a typo rather than a plan
export const SUBSCRIPTION_COUNT_MAX = 366;

const validatorMessages = [
	...sharedValidatorMessages,
	'invalid_variant_id',
	'invalid_interval_unit',
	'invalid_interval_count',
	'invalid_grace_period',
	'invalid_retry_count',
	'invalid_retry_interval',
] as const;

export class SubscriptionPlanValidator extends BaseValidator<
	typeof validatorMessages
> {
	private idParam(name: string) {
		return this.validateId(this.getMessage('invalid_id', { name: name }));
	}

	/** A whole number within the `smallint` range a plan stores; `positive` rules out zero. */
	private countSchema(
		key:
			| 'invalid_interval_count'
			| 'invalid_grace_period'
			| 'invalid_retry_count'
			| 'invalid_retry_interval',
		options: { positive: boolean; required: boolean },
	) {
		const message = this.getMessage(key);

		const schema = this.validateNumber(
			{ invalid: message, only_positive: message, no_decimals: message },
			{ required: true, onlyPositive: options.positive },
		).refine((value) => value >= 0 && value <= SUBSCRIPTION_COUNT_MAX, {
			message: message,
		});

		return options.required ? schema : schema.optional();
	}

	readonly create = z.object({
		variant_id: this.validateId(this.getMessage('invalid_variant_id')),
		interval_unit: this.validateEnum(
			SubscriptionIntervalUnitEnum,
			this.getMessage('invalid_interval_unit'),
		),
		interval_count: this.countSchema('invalid_interval_count', {
			positive: true,
			required: true,
		}),
		grace_period: this.countSchema('invalid_grace_period', {
			positive: false,
			required: false,
		}),
		retry_count: this.countSchema('invalid_retry_count', {
			positive: false,
			required: false,
		}),
		retry_interval: this.countSchema('invalid_retry_interval', {
			positive: true,
			required: false,
		}),
	});

	readonly read = z.object({
		id: this.idParam('id'),
	});

	readonly update = z
		.object({
			id: this.idParam('id'),
			interval_unit: this.validateEnum(
				SubscriptionIntervalUnitEnum,
				this.getMessage('invalid_interval_unit'),
				{ required: false },
			).optional(),
			interval_count: this.countSchema('invalid_interval_count', {
				positive: true,
				required: false,
			}),
			grace_period: this.countSchema('invalid_grace_period', {
				positive: false,
				required: false,
			}),
			retry_count: this.countSchema('invalid_retry_count', {
				positive: false,
				required: false,
			}),
			retry_interval: this.countSchema('invalid_retry_interval', {
				positive: true,
				required: false,
			}),
		})
		.refine((data) => hasAtLeastOneValue(data, paramsUpdateList), {
			message: this.getMessage('params_at_least_one', {
				params: paramsUpdateList.join(', '),
			}),
			path: ['_global'],
		});

	/** A new plan is a `draft`; it is offered, withdrawn and offered again through here. */
	readonly statusUpdate = z.object({
		id: this.idParam('id'),
		status: this.validateEnum(
			SubscriptionPlanStatusEnum,
			this.getMessage('invalid_status'),
		),
	});

	readonly delete = z.object({
		id: this.idParam('id'),
	});

	readonly restore = z.object({
		id: this.idParam('id'),
	});

	readonly find = this.validateFind({
		orderByEnum: OrderByEnum,
		defaultOrderBy: OrderByEnum.ID,

		directionEnum: OrderDirectionEnum,
		defaultDirection: OrderDirectionEnum.DESC,

		defaultLimit: Configuration.get('filter.limit'),
		defaultPage: 1,

		filterSchema: {
			id: this.validateIdFilter(
				this.getMessage('invalid_ids', { name: 'id' }),
				{ required: false },
			),
			variant_id: this.validateId(this.getMessage('invalid_variant_id'), {
				required: false,
			}),
			interval_unit: this.validateEnum(
				SubscriptionIntervalUnitEnum,
				this.getMessage('invalid_interval_unit'),
				{ required: false },
			),
			status: this.validateEnum(
				SubscriptionPlanStatusEnum,
				this.getMessage('invalid_status'),
				{ required: false },
			),
			term: this.validateString(this.getMessage('invalid_string'), {
				required: false,
				minChars: Configuration.get('filter.termMinLength'),
			}),
			is_deleted: this.validateBoolean(
				this.getMessage('invalid_boolean'),
				{ required: false },
			).default(false),
		},
	});
}
