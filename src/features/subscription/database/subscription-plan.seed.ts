import type { EntityManager } from 'typeorm';
import {
	isDirectRun,
	type SeedDefinition,
	type SeedSummary,
} from '@/database/seed/seed.helper';
import { runSeedFile } from '@/database/seed/seed.runner';
import OrderEntity, { OrderStatusEnum } from '@/features/order/order.entity';
import OrderLineEntity from '@/features/order/order-line.entity';
import ProductEntity, {
	ProductTypeEnum,
} from '@/features/product/product.entity';
import ProductVariantEntity from '@/features/product/product-variant.entity';
import SubscriptionPlanEntity, {
	type SubscriptionIntervalUnit,
	SubscriptionIntervalUnitEnum,
	SubscriptionPlanStatusEnum,
} from '@/features/subscription/subscription-plan.entity';
import type { EntityId } from '@/shared/types/entity-id.type';

const TARGET = 3;

/** Cycled by index: a monthly, a quarterly and a yearly plan, each chased a little differently. */
const TERMS: readonly {
	interval_unit: SubscriptionIntervalUnit;
	interval_count: number;
	grace_period: number;
	retry_count: number;
	retry_interval: number;
}[] = [
	{
		interval_unit: SubscriptionIntervalUnitEnum.MONTH,
		interval_count: 1,
		grace_period: 3,
		retry_count: 3,
		retry_interval: 2,
	},
	{
		interval_unit: SubscriptionIntervalUnitEnum.MONTH,
		interval_count: 3,
		grace_period: 7,
		retry_count: 3,
		retry_interval: 3,
	},
	{
		interval_unit: SubscriptionIntervalUnitEnum.YEAR,
		interval_count: 1,
		grace_period: 14,
		retry_count: 2,
		retry_interval: 7,
	},
];

/**
 * Demo subscription plans, on variants the demo orders already sold - so `subscription.seed.ts`
 * finds confirmed lines to start subscriptions from.
 *
 * Only on `digital` and `service` products (the cloud backup, security suite and IT support
 * `product.seed.ts` curates): a renewal bills the period and ships nothing, so
 * `SubscriptionPlanService` refuses a plan on goods. With none of them on an accepted order there
 * are no candidates and nothing is inserted.
 *
 * The natural key is the variant (one live plan per variant, `IDX_subscription_plan_variant_id`):
 * candidate `index` is the `index`-th variant, by id, sold on a confirmed or completed order. A
 * variant already holding a plan - seeded or made by hand - is left alone.
 */
export const subscriptionPlanSeed: SeedDefinition = {
	name: 'subscription-plan',
	run: async ({ manager }): Promise<SeedSummary> => {
		const repository = manager.getRepository(SubscriptionPlanEntity);

		const existing = new Set(
			(
				await repository.find({
					select: { variant_id: true },
					withDeleted: true,
				})
			).map((entry) => entry.variant_id),
		);

		const variants = await findSoldVariants(manager);

		let inserted = 0;
		let alreadyPresent = 0;

		for (let index = 0; index < TARGET; index++) {
			const variantId = variants[index];

			if (!variantId) {
				break;
			}

			if (existing.has(variantId)) {
				alreadyPresent++;
				continue;
			}

			await repository.save(
				repository.create({
					variant_id: variantId,
					...TERMS[index % TERMS.length],
					status: SubscriptionPlanStatusEnum.ACTIVE,
				}),
			);

			existing.add(variantId);
			inserted++;
		}

		return {
			entity: 'subscription-plan',
			alreadyPresent: alreadyPresent,
			inserted: inserted,
			target: TARGET,
			tableTotal: await repository.count({ withDeleted: true }),
		};
	},
};

/**
 * The variants of non-physical products sold on accepted orders, by id - a line priced on its own,
 * so a bundle header (`price: 0`) and its components (`parent_id`) are left out.
 */
async function findSoldVariants(manager: EntityManager): Promise<EntityId[]> {
	const rows = await manager
		.getRepository(OrderLineEntity)
		.createQueryBuilder('line')
		.innerJoin(OrderEntity, 'placed', 'placed.id = line.order_id')
		.innerJoin(
			ProductVariantEntity,
			'variant',
			'variant.id = line.variant_id',
		)
		.innerJoin(ProductEntity, 'product', 'product.id = variant.product_id')
		.select('DISTINCT line.variant_id', 'variant_id')
		.where('placed.status IN (:...statuses)', {
			statuses: [OrderStatusEnum.CONFIRMED, OrderStatusEnum.COMPLETED],
		})
		.andWhere('placed.deleted_at IS NULL')
		.andWhere('line.parent_id IS NULL')
		.andWhere('line.price > 0')
		.andWhere('product.type != :physical', {
			physical: ProductTypeEnum.PHYSICAL,
		})
		.orderBy('line.variant_id', 'ASC')
		.getRawMany<{ variant_id: EntityId }>();

	return rows.map((row) => row.variant_id);
}

if (isDirectRun(import.meta.url)) {
	await runSeedFile(subscriptionPlanSeed);
}
