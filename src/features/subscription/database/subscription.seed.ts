import { type EntityManager, In } from 'typeorm';
import {
	isDirectRun,
	type SeedDefinition,
	type SeedSummary,
} from '@/database/seed/seed.helper';
import { runSeedFile } from '@/database/seed/seed.runner';
import ClientEntity from '@/features/client/client.entity';
import OrderEntity, { OrderStatusEnum } from '@/features/order/order.entity';
import OrderLineEntity from '@/features/order/order-line.entity';
import SubscriptionEntity, {
	SubscriptionStatusEnum,
} from '@/features/subscription/subscription.entity';
import { subscriptionService } from '@/features/subscription/subscription.service';
import SubscriptionPlanEntity from '@/features/subscription/subscription-plan.entity';
import { addCalendarInterval } from '@/helpers/date.helper';
import type { EntityId } from '@/shared/types/entity-id.type';

const TARGET = 6;

/**
 * What each row is left as, cycled by index so every state a dashboard filter offers has rows.
 * `expired` is absent on purpose, as is a renewal being collected: both are what the renewal cron
 * writes around an issued renewal invoice, and a seed writing them by hand would leave the evidence
 * and the documents disagreeing with the row. Run the cron to see them.
 */
const STATE_CYCLE = [
	'active',
	'active',
	'cancel_at_period_end',
	'paused',
	'canceled',
	'active',
] as const;

/**
 * Demo subscriptions on the order lines that bought a planned variant - one per line, through
 * `SubscriptionService.startWithin`, so the terms are copied off the line and the plan exactly as a
 * confirmed order copies them, and the number comes from the `S` series.
 *
 * Each started somewhere inside its first period (the share drawn from the seeded `random`), so the
 * period runs out at different points ahead and the renewal cron has rows coming due. The states
 * that are an operator's act - paused, canceled, set to end with the period - are then written as
 * `updateStatus` and `cancel` write them.
 *
 * The natural key is the order line (`IDX_subscription_order_line_id`): candidate `index` is the
 * `index`-th eligible line by id, and a line already holding a subscription - deleted ones
 * included - is left alone. With no plans seeded there are no candidates and nothing is inserted.
 */
export const subscriptionSeed: SeedDefinition = {
	name: 'subscription',
	run: async ({ manager, random }): Promise<SeedSummary> => {
		const repository = manager.getRepository(SubscriptionEntity);

		const existing = new Set(
			(
				await repository.find({
					select: { order_line_id: true },
					withDeleted: true,
				})
			).map((entry) => entry.order_line_id),
		);

		const plans = new Map(
			(await manager.getRepository(SubscriptionPlanEntity).find()).map(
				(plan) => [plan.variant_id, plan],
			),
		);

		const lines = await findPlannedLines(manager, [...plans.keys()]);

		let inserted = 0;
		let alreadyPresent = 0;

		for (let index = 0; index < TARGET; index++) {
			// Drawn before the skip, so the rows stay a pure function of the index across re-runs
			const share = random();

			const line = lines[index];

			if (!line) {
				break;
			}

			if (existing.has(line.id)) {
				alreadyPresent++;
				continue;
			}

			const plan = plans.get(line.variant_id);

			if (!plan) {
				continue;
			}

			const now = new Date();
			const periodMs =
				addCalendarInterval(
					now,
					plan.interval_unit,
					plan.interval_count,
				).getTime() - now.getTime();

			// Inside the first period, never at its very end - the period stays ahead of now
			const startAt = new Date(now.getTime() - share * 0.9 * periodMs);
			const midway = new Date((startAt.getTime() + now.getTime()) / 2);

			const entry = await subscriptionService.startWithin(manager, {
				line: line,
				plan: plan,
				userId: line.user_id,
				startAt: startAt,
				autoRenew: true,
				notes: 'Demo subscription',
			});

			const state = STATE_CYCLE[index % STATE_CYCLE.length];

			if (state !== 'active') {
				entry.next_billing_at = null;

				if (state === 'paused') {
					entry.status = SubscriptionStatusEnum.PAUSED;
				}

				if (state === 'cancel_at_period_end') {
					entry.auto_renew = false;
					entry.canceled_at = midway;
				}

				if (state === 'canceled') {
					entry.status = SubscriptionStatusEnum.CANCELED;
					entry.canceled_at = midway;
					entry.ended_at = midway;
				}

				await manager.save(entry);
			}

			existing.add(line.id);
			inserted++;
		}

		return {
			entity: 'subscription',
			alreadyPresent: alreadyPresent,
			inserted: inserted,
			target: TARGET,
			tableTotal: await repository.count({ withDeleted: true }),
		};
	},
};

/**
 * The lines of accepted orders that bought one of these variants, by id, each with the account of
 * the order's client - who the subscription grants access to.
 */
async function findPlannedLines(
	manager: EntityManager,
	variantIds: EntityId[],
): Promise<(OrderLineEntity & { user_id: EntityId | null })[]> {
	if (variantIds.length === 0) {
		return [];
	}

	const lines = await manager
		.getRepository(OrderLineEntity)
		.createQueryBuilder('line')
		.innerJoin(OrderEntity, 'placed', 'placed.id = line.order_id')
		.where('placed.status IN (:...statuses)', {
			statuses: [OrderStatusEnum.CONFIRMED, OrderStatusEnum.COMPLETED],
		})
		.andWhere('placed.deleted_at IS NULL')
		.andWhere('line.parent_id IS NULL')
		.andWhere('line.price > 0')
		.andWhere('line.variant_id IN (:...variantIds)', { variantIds })
		.orderBy('line.id', 'ASC')
		.getMany();

	const orders = await manager.getRepository(OrderEntity).find({
		select: { id: true, client_id: true },
		where: { id: In([...new Set(lines.map((line) => line.order_id))]) },
	});

	const clients = await manager.getRepository(ClientEntity).find({
		select: { id: true, user_id: true },
		where: { id: In([...new Set(orders.map((order) => order.client_id))]) },
		withDeleted: true,
	});

	const clientOf = new Map(
		orders.map((order) => [order.id, order.client_id]),
	);
	const userOf = new Map(
		clients.map((client) => [client.id, client.user_id]),
	);

	return lines.map((line) => {
		const clientId = clientOf.get(line.order_id);

		return Object.assign(line, {
			user_id: clientId ? (userOf.get(clientId) ?? null) : null,
		});
	});
}

if (isDirectRun(import.meta.url)) {
	await runSeedFile(subscriptionSeed);
}
