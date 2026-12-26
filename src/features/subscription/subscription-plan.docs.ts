import { Configuration } from '@/config/settings.config';
import type { subscriptionPlanController } from '@/features/subscription/subscription-plan.controller';
import {
	STATUS_TRANSITIONS,
	SubscriptionIntervalUnitEnum,
	SubscriptionPlanStatusEnum,
} from '@/features/subscription/subscription-plan.entity';
import {
	OrderByEnum,
	paramsUpdateList,
	SUBSCRIPTION_COUNT_MAX,
} from '@/features/subscription/subscription-plan.validator';
import {
	type ApiInputDocumentation,
	helperApiInputDocumentation,
} from '@/helpers/api-documentation.helper';
import { OrderDirectionEnum } from '@/shared/abstracts/entity.abstract';

const entrySample: Record<string, unknown> = {
	id: '01a259ac-d606-75b0-a682-473a6cd3054e',
	variant_id: '01a259ac-bc5b-73c1-9e76-0e756dd39c8b',
	interval_unit: SubscriptionIntervalUnitEnum.MONTH,
	interval_count: 1,
	grace_period: 2,
	retry_count: 3,
	retry_interval: 2,
	status: SubscriptionPlanStatusEnum.ACTIVE,
	created_at: '2026-12-09T07:20:56.653Z',
	updated_at: null,
	deleted_at: null,
};

const listSample: Record<string, unknown> = {
	...entrySample,
	variant: {
		id: entrySample.variant_id,
		product_id: '01a259ac-a102-7d4e-8f61-3b5c7d9e1f23',
		sku: 'NEWS-MONTHLY',
	},
};

const idParams = {
	id: { type: 'string' as const, required: true },
};

const countParam = (what: string, minimum: number, defaultValue: number) => ({
	type: 'number' as const,
	required: false,
	default: defaultValue,
	condition: `${what}, a whole number from ${minimum} to ${SUBSCRIPTION_COUNT_MAX}`,
});

const termsNote =
	'No price: a plan is bought by ordering its variant, so the first period is priced like any order line, and each subscription copies that price and these terms when it starts. Editing a plan moves no running subscription';

/** The recurring terms a variant is sold under; gated on the `subscription` permissions. */
export const docs: Record<
	keyof typeof subscriptionPlanController,
	ApiInputDocumentation
> = {
	create: helperApiInputDocumentation({
		description: 'Create a subscription plan for a variant',
		withBearerAuth: true,
		success: {
			status: 201,
			description: 'Subscription plan created successfully',
			dataSample: entrySample,
		},
		withAuthErrors: true,
		withErrors: [404, 409, 422],
		request: {
			notes: `One live plan per variant (409), and only on a digital product or a service (409) - a renewal bills the period but ships nothing. ${termsNote}. Once a plan is active, confirming an order holding its variant starts a subscription per line`,
			body: {
				variant_id: { type: 'string', required: true },
				interval_unit: {
					type: 'enum',
					required: true,
					values: Object.values(SubscriptionIntervalUnitEnum),
				},
				interval_count: {
					type: 'number',
					required: true,
					condition: `units per period, a whole number from 1 to ${SUBSCRIPTION_COUNT_MAX} - 3 x month is a quarter`,
				},
				grace_period: countParam(
					'days an unpaid renewal keeps its access past the period end',
					0,
					0,
				),
				retry_count: countParam(
					'collection retries after the first attempt',
					0,
					3,
				),
				retry_interval: countParam('days between attempts', 1, 2),
			},
			sample: {
				variant_id: entrySample.variant_id,
				interval_unit: SubscriptionIntervalUnitEnum.MONTH,
				interval_count: 1,
			},
		},
	}),
	read: helperApiInputDocumentation({
		description: 'Get subscription plan',
		withBearerAuth: true,
		success: {
			status: 200,
			description: 'Subscription plan details',
			dataSample: entrySample,
		},
		withAuthErrors: true,
		withErrors: [404],
		request: {
			params: idParams,
		},
	}),
	update: helperApiInputDocumentation({
		description: 'Update subscription plan',
		withBearerAuth: true,
		success: {
			status: 200,
			description: 'Subscription plan updated successfully',
			dataSample: entrySample,
		},
		withAuthErrors: true,
		withErrors: [404, 422],
		request: {
			notes: `At least one of: ${paramsUpdateList.join(', ')}. The variant cannot change - the subscriptions started from the plan were bought as it. ${termsNote}`,
			params: idParams,
			body: {
				interval_unit: {
					type: 'enum',
					required: false,
					values: Object.values(SubscriptionIntervalUnitEnum),
				},
				interval_count: { type: 'number', required: false },
				grace_period: { type: 'number', required: false },
				retry_count: { type: 'number', required: false },
				retry_interval: { type: 'number', required: false },
			},
			sample: { retry_count: 5 },
		},
	}),
	statusUpdate: helperApiInputDocumentation({
		description: 'Update subscription plan status',
		withBearerAuth: true,
		success: {
			status: 200,
			description: 'Subscription plan status updated successfully',
		},
		withAuthErrors: true,
		withErrors: [400, 404, 409],
		request: {
			notes: `A new plan is a \`${SubscriptionPlanStatusEnum.DRAFT}\`. Only an \`${SubscriptionPlanStatusEnum.ACTIVE}\` plan starts a subscription when an order is confirmed; an \`${SubscriptionPlanStatusEnum.INACTIVE}\` one starts none but can still be started from by hand, and a draft cannot. Activating re-checks that the product is not physical (409). Running subscriptions are not affected. Allowed moves: ${Object.entries(
				STATUS_TRANSITIONS,
			)
				.map(([from, to]) => `${from} -> ${to.join(', ') || '(final)'}`)
				.join('; ')}`,
			params: {
				...idParams,
				status: {
					type: 'enum',
					required: true,
					values: Object.values(SubscriptionPlanStatusEnum),
				},
			},
		},
	}),
	delete: helperApiInputDocumentation({
		description: 'Delete subscription plan',
		withBearerAuth: true,
		success: {
			status: 200,
			description: 'Subscription plan deleted successfully',
		},
		withAuthErrors: true,
		withErrors: [404],
		request: {
			notes: 'Soft delete. The variant stops starting subscriptions; the ones already running keep renewing on the terms they copied',
			params: idParams,
		},
	}),
	restore: helperApiInputDocumentation({
		description: 'Restore subscription plan',
		withBearerAuth: true,
		success: {
			status: 200,
			description: 'Subscription plan restored successfully',
		},
		withAuthErrors: true,
		withErrors: [404, 409],
		request: {
			notes: 'A restored plan claims its variant again - 409 when another plan took it meanwhile, or when its product is now physical',
			params: idParams,
		},
	}),
	find: helperApiInputDocumentation({
		description: 'Get subscription plans',
		withBearerAuth: true,
		success: {
			status: 200,
			description: 'Subscription plan list, each with its variant',
			dataSample: {
				entries: [listSample],
				pagination: { page: 1, limit: 10, total: 1 },
				query: {
					order_by: OrderByEnum.ID,
					direction: OrderDirectionEnum.DESC,
					limit: 10,
					page: 1,
					filter: { is_deleted: false },
				},
			},
		},
		withAuthErrors: true,
		withErrors: [422],
		request: {
			query: {
				page: { type: 'number', required: false, default: 1 },
				limit: {
					type: 'number',
					required: false,
					default: Configuration.get('filter.limit'),
				},
				order_by: {
					type: 'enum',
					required: false,
					values: Object.values(OrderByEnum),
					default: OrderByEnum.ID,
				},
				direction: {
					type: 'enum',
					required: false,
					values: Object.values(OrderDirectionEnum),
					default: OrderDirectionEnum.DESC,
				},
				filter: {
					id: { type: 'string', required: false },
					variant_id: { type: 'string', required: false },
					interval_unit: {
						type: 'enum',
						required: false,
						values: Object.values(SubscriptionIntervalUnitEnum),
					},
					status: {
						type: 'enum',
						required: false,
						values: Object.values(SubscriptionPlanStatusEnum),
					},
					term: {
						type: 'string',
						required: false,
						condition: `the variant's SKU, at least ${Configuration.get('filter.termMinLength')} characters`,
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
};
