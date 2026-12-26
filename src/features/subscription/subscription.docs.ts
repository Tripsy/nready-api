import { Configuration } from '@/config/settings.config';
import type { subscriptionController } from '@/features/subscription/subscription.controller';
import {
	MANUAL_STATUSES,
	STATUS_TRANSITIONS,
	SubscriptionStatusEnum,
} from '@/features/subscription/subscription.entity';
import {
	EvidenceOrderByEnum,
	OrderByEnum,
	paramsUpdateList,
	SUBSCRIPTION_NOTES_MAX,
} from '@/features/subscription/subscription.validator';
import { SubscriptionEvidenceStatusEnum } from '@/features/subscription/subscription-evidence.entity';
import { SubscriptionIntervalUnitEnum } from '@/features/subscription/subscription-plan.entity';
import { SUBSCRIPTION_COUNT_MAX } from '@/features/subscription/subscription-plan.validator';
import {
	type ApiInputDocumentation,
	helperApiInputDocumentation,
} from '@/helpers/api-documentation.helper';
import { OrderDirectionEnum } from '@/shared/abstracts/entity.abstract';

const entrySample: Record<string, unknown> = {
	id: '01a259ad-41e8-70df-a519-bd1e51c65266',
	order_id: '01a259ab-47d1-75fb-ad58-cc9d9457bb5b',
	order_line_id: '01a259ab-4a1e-7c2d-9b31-0d4e2f6a7c10',
	plan_id: '01a259ac-d606-75b0-a682-473a6cd3054e',
	user_id: '01a259ab-3c11-7e8a-8f42-6b2d0c9e1a55',
	ref_code: 'S',
	ref_number: 12,
	status: SubscriptionStatusEnum.ACTIVE,
	price: 73.55,
	currency: 'RON',
	vat_rate: 21,
	quantity: 1,
	interval_unit: SubscriptionIntervalUnitEnum.MONTH,
	interval_count: 1,
	current_period_start: '2026-12-09T07:20:56.653Z',
	current_period_end: '2027-01-09T07:20:56.653Z',
	next_billing_at: '2027-01-09T07:20:56.653Z',
	canceled_at: null,
	ended_at: null,
	auto_renew: true,
	renewal_invoice_id: null,
	grace_period: 2,
	retry_count: 1,
	retry_interval: 1,
	retry_attempts: 0,
	notes: null,
	details: null,
	created_at: '2026-12-09T07:20:56.653Z',
	updated_at: null,
	deleted_at: null,
};

const readSample: Record<string, unknown> = {
	...entrySample,
	order: {
		id: '01a259ab-47d1-75fb-ad58-cc9d9457bb5b',
		ref_code: 'ORD',
		ref_number: 7,
	},
};

const evidenceSample: Record<string, unknown> = {
	id: '01a259ad-6a10-7b3c-8e21-4f5a6b7c8d90',
	subscription_id: entrySample.id,
	invoice_id: '01a259ad-5f02-7a1b-9c3d-2e4f6a8b0c12',
	status: SubscriptionEvidenceStatusEnum.FAILED,
	attempt: 1,
	period_end: '2027-02-09T07:20:56.653Z',
	response_data: null,
	fail_reason: 'unpaid',
	recorded_at: '2027-01-09T07:21:56.653Z',
};

/** Rendered as `active -> paused | canceled | expired`, one hop per entry. */
const statusTransitionNote = Object.entries(STATUS_TRANSITIONS)
	.map(([from, to]) => `${from} -> ${to.length ? to.join(' | ') : '(none)'}`)
	.join('; ');

const idParams = {
	id: { type: 'string' as const, required: true },
};

const countParam = (what: string, minimum: number) => ({
	type: 'number' as const,
	required: false,
	condition: `${what}, a whole number from ${minimum} to ${SUBSCRIPTION_COUNT_MAX}`,
});

const notesParam = {
	type: 'string' as const,
	required: false,
	condition: `internal, up to ${SUBSCRIPTION_NOTES_MAX} characters`,
};

const pageParams = (orderByValues: string[], defaultOrderBy: string) => ({
	page: { type: 'number' as const, required: false, default: 1 },
	limit: {
		type: 'number' as const,
		required: false,
		default: Configuration.get('filter.limit'),
	},
	order_by: {
		type: 'enum' as const,
		required: false,
		values: orderByValues,
		default: defaultOrderBy,
	},
	direction: {
		type: 'enum' as const,
		required: false,
		values: Object.values(OrderDirectionEnum),
		default: OrderDirectionEnum.DESC,
	},
});

const cycleNote = `At the period end the renewal cron raises and issues a subscription invoice for the next period, at the subscription's own terms - the first collection attempt. Paid, the period moves on from the old end. Unpaid, it is retried every retry_interval days, retry_count times; the subscription expires once every retry has failed and grace_period days past the period end have run out, staying ${SubscriptionStatusEnum.ACTIVE} - with its access - until then`;

/**
 * A subscription holds a copy of the terms it renews under and the period it is in; its renewal
 * documents are ordinary `subscription` invoices on its order. The docs say, per action, which of
 * those it touches.
 */
export const docs: Record<
	keyof typeof subscriptionController,
	ApiInputDocumentation
> = {
	create: helperApiInputDocumentation({
		description: 'Start a subscription from an order line',
		withBearerAuth: true,
		success: {
			status: 201,
			description: 'Subscription created successfully',
			dataSample: entrySample,
		},
		withAuthErrors: true,
		withErrors: [404, 409, 422],
		request: {
			notes: `Subscriptions start on their own when an order is confirmed, one per line whose variant has an active plan; this is for a line that was missed. The order must be confirmed or completed, the variant must have a live plan that is active or inactive (409 for a draft), and the line must hold no live subscription (409). Price (before discount), currency, VAT rate and quantity are copied from the line, the interval and retry terms from the plan; the number is allocated from the S series. ${cycleNote}`,
			body: {
				order_line_id: { type: 'string', required: true },
				user_id: {
					type: 'string',
					required: false,
					condition:
						"who the subscription grants access to; left out, the account of the order's client",
				},
				start_at: {
					type: 'string',
					required: false,
					condition: 'YYYY-MM-DD; left out, now',
				},
				auto_renew: {
					type: 'boolean',
					required: false,
					default: true,
				},
				notes: notesParam,
			},
			sample: {
				order_line_id: entrySample.order_line_id,
			},
		},
	}),
	read: helperApiInputDocumentation({
		description: 'Get subscription',
		withBearerAuth: true,
		success: {
			status: 200,
			description: 'Subscription details',
			dataSample: readSample,
		},
		withAuthErrors: true,
		withErrors: [404],
		request: {
			params: idParams,
		},
	}),
	update: helperApiInputDocumentation({
		description: 'Update subscription terms',
		withBearerAuth: true,
		success: {
			status: 200,
			description: 'Subscription updated successfully',
			dataSample: entrySample,
		},
		withAuthErrors: true,
		withErrors: [404, 409, 422],
		request: {
			notes: `At least one of: ${paramsUpdateList.join(', ')}. The terms apply from the next renewal - a renewal document already raised keeps its figures. Turning auto_renew off stops the next renewal (the subscription is canceled at its period end); turning it back on withdraws that. An ended subscription takes notes only (409). The period itself moves only as renewals are paid`,
			params: idParams,
			body: {
				user_id: { type: 'string', required: false },
				price: {
					type: 'number',
					required: false,
					condition:
						'unit price excluding VAT, 2 decimals, 0 or more',
				},
				vat_rate: {
					type: 'number',
					required: false,
					condition: '0 to 100, 2 decimals',
				},
				quantity: {
					type: 'number',
					required: false,
					condition: 'more than 0, 2 decimals',
				},
				auto_renew: { type: 'boolean', required: false },
				grace_period: countParam('days past the period end', 0),
				retry_count: countParam('retries after the first attempt', 0),
				retry_interval: countParam('days between attempts', 1),
				notes: notesParam,
			},
			sample: { price: 79.9, auto_renew: true },
		},
	}),
	delete: helperApiInputDocumentation({
		description: 'Delete subscription',
		withBearerAuth: true,
		success: {
			status: 200,
			description: 'Subscription deleted successfully',
		},
		withAuthErrors: true,
		withErrors: [404, 409],
		request: {
			notes: `Soft delete, for a subscription that has ended - ${SubscriptionStatusEnum.CANCELED} or ${SubscriptionStatusEnum.EXPIRED}. A running one answers 409: cancel it first`,
			params: idParams,
		},
	}),
	restore: helperApiInputDocumentation({
		description: 'Restore subscription',
		withBearerAuth: true,
		success: {
			status: 200,
			description: 'Subscription restored successfully',
		},
		withAuthErrors: true,
		withErrors: [404, 409],
		request: {
			notes: 'A restored subscription claims its order line again - 409 when another subscription took it meanwhile',
			params: idParams,
		},
	}),
	find: helperApiInputDocumentation({
		description: 'Get subscriptions',
		withBearerAuth: true,
		success: {
			status: 200,
			description: 'Subscription list',
			dataSample: {
				entries: [entrySample],
				pagination: { page: 1, limit: 10, total: 1 },
				query: {
					order_by: OrderByEnum.ID,
					direction: OrderDirectionEnum.DESC,
					limit: 10,
					page: 1,
					filter: {
						status: SubscriptionStatusEnum.ACTIVE,
						is_deleted: false,
					},
				},
			},
		},
		withAuthErrors: true,
		withErrors: [422],
		request: {
			query: {
				...pageParams(Object.values(OrderByEnum), OrderByEnum.ID),
				filter: {
					id: { type: 'string', required: false },
					order_id: { type: 'string', required: false },
					plan_id: { type: 'string', required: false },
					user_id: { type: 'string', required: false },
					status: {
						type: 'enum',
						required: false,
						values: Object.values(SubscriptionStatusEnum),
					},
					auto_renew: { type: 'boolean', required: false },
					period_end_start: {
						type: 'string',
						required: false,
						condition: 'current_period_end from, YYYY-MM-DD',
					},
					period_end_end: {
						type: 'string',
						required: false,
						condition: 'current_period_end until, YYYY-MM-DD',
					},
					term: {
						type: 'string',
						required: false,
						condition:
							'the number in its series, or a written reference such as S-12',
					},
					is_deleted: {
						type: 'boolean',
						required: false,
						default: false,
					},
				},
			},
		},
	}),
	evidence: helperApiInputDocumentation({
		description: 'Get the renewal history of a subscription',
		withBearerAuth: true,
		success: {
			status: 200,
			description: 'Renewal attempts, newest first',
			dataSample: {
				entries: [evidenceSample],
				pagination: { page: 1, limit: 10, total: 1 },
				query: {
					order_by: EvidenceOrderByEnum.ID,
					direction: OrderDirectionEnum.DESC,
					limit: 10,
					page: 1,
					filter: {},
				},
			},
		},
		withAuthErrors: true,
		withErrors: [404, 422],
		request: {
			notes: `One row per collection attempt: ${SubscriptionEvidenceStatusEnum.SUCCESS} when the renewal was paid and the period moved on, ${SubscriptionEvidenceStatusEnum.FAILED} with fail_reason otherwise - the payment status found, or why the document could not be raised or issued (invoice_id is then null, or names the draft left standing)`,
			params: idParams,
			query: {
				...pageParams(
					Object.values(EvidenceOrderByEnum),
					EvidenceOrderByEnum.ID,
				),
				filter: {
					status: {
						type: 'enum',
						required: false,
						values: Object.values(SubscriptionEvidenceStatusEnum),
					},
				},
			},
		},
	}),
	cancel: helperApiInputDocumentation({
		description: 'Cancel subscription',
		withBearerAuth: true,
		success: {
			status: 200,
			description:
				'Subscription canceled, or set to end with its current period',
			dataSample: { ...entrySample, auto_renew: false },
		},
		withAuthErrors: true,
		withErrors: [404, 409, 422],
		request: {
			notes: `at_period_end (the default) stops renewal and lets the paid period run out - the subscription stays ${SubscriptionStatusEnum.ACTIVE} and moves to ${SubscriptionStatusEnum.CANCELED} at current_period_end. It ends now instead when there is nothing to run out: the subscription is ${SubscriptionStatusEnum.PAUSED}, or its period has ended and a renewal is being collected. A renewal document already issued is left standing - reverse it to take the claim back. 409 for an ended subscription`,
			params: idParams,
			body: {
				at_period_end: {
					type: 'boolean',
					required: false,
					default: true,
				},
			},
			sample: { at_period_end: false },
		},
	}),
	statusUpdate: helperApiInputDocumentation({
		description: 'Pause or resume subscription',
		withBearerAuth: true,
		success: {
			status: 200,
			description: 'Subscription status updated successfully',
		},
		withAuthErrors: true,
		withErrors: [400, 404, 409],
		request: {
			notes: `The route takes ${MANUAL_STATUSES.join(', ')}; canceling goes through /cancel, and ${SubscriptionStatusEnum.EXPIRED} is reached only by the renewal cron. Allowed moves: ${statusTransitionNote}. Paused, nothing is billed and no access is granted. Resumed after the period ran out, the period closes at the resume and the next renewal is raised straight away - the paused time is neither granted nor billed. Resumed with a renewal open, collecting it carries on`,
			params: {
				id: { type: 'string', required: true },
				status: {
					type: 'enum',
					required: true,
					values: [...MANUAL_STATUSES],
				},
			},
		},
	}),
};
