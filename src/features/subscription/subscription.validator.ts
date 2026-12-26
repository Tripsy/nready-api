import { z } from 'zod';
import { Configuration } from '@/config/settings.config';
import {
	MANUAL_STATUSES,
	SubscriptionStatusEnum,
} from '@/features/subscription/subscription.entity';
import { SubscriptionEvidenceStatusEnum } from '@/features/subscription/subscription-evidence.entity';
import { SUBSCRIPTION_COUNT_MAX } from '@/features/subscription/subscription-plan.validator';
import { hasAtLeastOneValue } from '@/helpers/objects.helper';
import { OrderDirectionEnum } from '@/shared/abstracts/entity.abstract';
import {
	BaseValidator,
	sharedValidatorMessages,
} from '@/shared/abstracts/validator.abstract';

/**
 * What an update may change: the copied terms an operator corrects by hand, and the renewal
 * settings. Not the period - it moves only as renewals are paid - and not the order line, which is
 * what the subscription was bought as.
 */
export const paramsUpdateList: string[] = [
	'user_id',
	'price',
	'vat_rate',
	'quantity',
	'auto_renew',
	'grace_period',
	'retry_count',
	'retry_interval',
	'notes',
];

export const OrderByEnum = {
	ID: 'id',
	REF_NUMBER: 'ref_number',
	STATUS: 'status',
	CURRENT_PERIOD_END: 'current_period_end',
	NEXT_BILLING_AT: 'next_billing_at',
	CREATED_AT: 'created_at',
} as const;

export const EvidenceOrderByEnum = {
	ID: 'id',
	RECORDED_AT: 'recorded_at',
} as const;

// `numeric(12,2)` / `numeric(5,2)` on the row
const QUANTITY_MAX = 9_999_999_999.99;
const PRICE_MAX = 9_999_999_999.99;
const VAT_RATE_MAX = 100;

export const SUBSCRIPTION_NOTES_MAX = 2000;

const validatorMessages = [
	...sharedValidatorMessages,
	'invalid_order_line_id',
	'invalid_order_id',
	'invalid_plan_id',
	'invalid_user_id',
	'invalid_price',
	'invalid_vat_rate',
	'invalid_quantity',
	'invalid_grace_period',
	'invalid_retry_count',
	'invalid_retry_interval',
	'invalid_start_at',
] as const;

export class SubscriptionValidator extends BaseValidator<
	typeof validatorMessages
> {
	private idParam(name: string) {
		return this.validateId(this.getMessage('invalid_id', { name: name }));
	}

	private notesSchema() {
		return this.validateString(this.getMessage('invalid_notes'), {
			required: false,
			maxChars: SUBSCRIPTION_NOTES_MAX,
		});
	}

	/** A whole number of days or attempts, within the `smallint` the row stores. */
	private countSchema(
		key:
			| 'invalid_grace_period'
			| 'invalid_retry_count'
			| 'invalid_retry_interval',
		positive: boolean,
	) {
		const message = this.getMessage(key);

		return this.validateNumber(
			{ invalid: message, only_positive: message, no_decimals: message },
			{ required: true, onlyPositive: positive },
		)
			.refine((value) => value >= 0 && value <= SUBSCRIPTION_COUNT_MAX, {
				message: message,
			})
			.optional();
	}

	/** A decimal figure up to `max`, zero allowed only when `allowZero`. */
	private amountSchema(
		key: 'invalid_price' | 'invalid_vat_rate' | 'invalid_quantity',
		options: { max: number; allowZero: boolean },
	) {
		const message = this.getMessage(key);

		return this.validateNumber(
			{
				invalid: message,
				only_positive: message,
				max_decimals: message,
			},
			{ required: true, onlyPositive: false, allowDecimals: 2 },
		)
			.refine(
				(value) =>
					(options.allowZero ? value >= 0 : value > 0) &&
					value <= options.max,
				{ message: message },
			)
			.optional();
	}

	/**
	 * Back office: a subscription started by hand from an order line. The terms come from the line
	 * and the variant's plan; `user_id` defaults to the account of the order's client, `start_at`
	 * to now.
	 */
	readonly create = z.object({
		order_line_id: this.validateId(
			this.getMessage('invalid_order_line_id'),
		),
		user_id: this.validateId(this.getMessage('invalid_user_id'), {
			required: false,
		}),
		start_at: this.validateDate(
			{
				invalid_date: this.getMessage('invalid_start_at'),
				invalid_date_format: this.getMessage('invalid_date_format'),
			},
			{ required: false },
		),
		auto_renew: this.validateBoolean(this.getMessage('invalid_boolean'), {
			required: false,
		}).optional(),
		notes: this.notesSchema(),
	});

	readonly read = z.object({
		id: this.idParam('id'),
	});

	readonly update = z
		.object({
			id: this.idParam('id'),
			user_id: this.validateId(this.getMessage('invalid_user_id'), {
				required: false,
			}),
			price: this.amountSchema('invalid_price', {
				max: PRICE_MAX,
				allowZero: true,
			}),
			vat_rate: this.amountSchema('invalid_vat_rate', {
				max: VAT_RATE_MAX,
				allowZero: true,
			}),
			quantity: this.amountSchema('invalid_quantity', {
				max: QUANTITY_MAX,
				allowZero: false,
			}),
			auto_renew: this.validateBoolean(
				this.getMessage('invalid_boolean'),
				{ required: false },
			).optional(),
			grace_period: this.countSchema('invalid_grace_period', false),
			retry_count: this.countSchema('invalid_retry_count', false),
			retry_interval: this.countSchema('invalid_retry_interval', true),
			notes: this.notesSchema(),
		})
		.refine((data) => hasAtLeastOneValue(data, paramsUpdateList), {
			message: this.getMessage('params_at_least_one', {
				params: paramsUpdateList.join(', '),
			}),
			path: ['_global'],
		});

	/** Pause and resume only - see `MANUAL_STATUSES`. */
	readonly statusUpdate = z.object({
		id: this.idParam('id'),
		status: z.enum(MANUAL_STATUSES, {
			message: this.getMessage('invalid_status'),
		}),
	});

	/**
	 * `at_period_end` (the default) lets the paid period run out and stops the renewal; false ends
	 * the subscription now.
	 */
	readonly cancel = z.object({
		id: this.idParam('id'),
		at_period_end: this.validateBoolean(
			this.getMessage('invalid_boolean'),
			{
				required: false,
			},
		).default(true),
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
			order_id: this.validateId(this.getMessage('invalid_order_id'), {
				required: false,
			}),
			plan_id: this.validateId(this.getMessage('invalid_plan_id'), {
				required: false,
			}),
			user_id: this.validateId(this.getMessage('invalid_user_id'), {
				required: false,
			}),
			status: this.validateEnum(
				SubscriptionStatusEnum,
				this.getMessage('invalid_status'),
				{ required: false },
			),
			auto_renew: this.validateBoolean(
				this.getMessage('invalid_boolean'),
				{ required: false },
			),
			period_end_start: this.validateDate(
				{
					invalid_date: this.getMessage('invalid_date'),
					invalid_date_format: this.getMessage('invalid_date_format'),
				},
				{ required: false },
			),
			period_end_end: this.validateDate(
				{
					invalid_date: this.getMessage('invalid_date'),
					invalid_date_format: this.getMessage('invalid_date_format'),
				},
				{ required: false },
			),
			term: this.validateString(this.getMessage('invalid_string'), {
				required: false,
				minChars: 1,
			}),
			is_deleted: this.validateBoolean(
				this.getMessage('invalid_boolean'),
				{ required: false },
			).default(false),
		},
	});

	/** A subscription's renewal history; the subscription's `id` comes from the path, through `read`. */
	readonly findEvidence = this.validateFind({
		orderByEnum: EvidenceOrderByEnum,
		defaultOrderBy: EvidenceOrderByEnum.ID,

		directionEnum: OrderDirectionEnum,
		defaultDirection: OrderDirectionEnum.DESC,

		defaultLimit: Configuration.get('filter.limit'),
		defaultPage: 1,

		filterSchema: {
			status: this.validateEnum(
				SubscriptionEvidenceStatusEnum,
				this.getMessage('invalid_status'),
				{ required: false },
			),
		},
	});
}
