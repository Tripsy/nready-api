import { In } from 'typeorm';
import dataSource from '@/config/data-source.config';
import { lang } from '@/config/message.setup';
import {
	DiscountReasonEnum,
	type DiscountScope,
	DiscountScopeEnum,
	type DiscountSnapshot,
} from '@/features/discount/discount.entity';
import {
	computeOrderReductions,
	computeReduction,
	type DiscountResolutionService,
	discountResolutionService,
	type OrderDiscountBasis,
} from '@/features/discount/discount-resolution.service';
import type { ManualDiscount } from '@/features/order/order.entity';
import ProductCategoryEntity from '@/features/product/product-category.entity';
import ProductPriceEntity from '@/features/product/product-price.entity';
import ProductVariantEntity from '@/features/product/product-variant.entity';
import { roundMoney } from '@/helpers/shop.helper';
import type { EntityId } from '@/shared/types/entity-id.type';

/** What the resolver needs from one line of the document being composed. */
export type OrderDiscountLine = {
	variant_id: EntityId;
	product_id: EntityId;
	quantity: number;
	/** Unit price excluding VAT, in the document's currency, as the operator stated it. */
	price: number;
	/** Replaces the catalog's line pass for this line when stated. */
	discount?: ManualDiscount | null;
};

export type OrderLineDiscount = {
	/**
	 * The rules that reduced this line, each carrying the share it took - the line's own best
	 * discount, then an order-wide campaign apportioned onto it. Null when none applied.
	 */
	snapshots: DiscountSnapshot[] | null;
	/** Money off the whole line, in the document's currency - the snapshots above, summed. */
	reduction: number;
};

/** What the catalog took off a whole document. */
export type OrderDocumentDiscount = {
	/** Index-aligned with the lines handed in. */
	lines: OrderLineDiscount[];
	/**
	 * The order-wide discount that applied, or null - the catalog's campaign, or the operator's
	 * typed one (`manual`), whose snapshot is kept even where it took nothing off.
	 */
	campaign: DiscountSnapshot | null;
	/**
	 * What `campaign` took off the document. **Already inside the line reductions above** - it is
	 * stated separately so a reader can see what the campaign was worth, never to be subtracted
	 * a second time.
	 */
	campaign_reduction: number;
};

export type OrderDiscountContext = {
	clientId: EntityId;
	currency: string;
	/** Rate to the base currency, following `order_line.exchange_rate`. */
	exchangeRate: number;
	/**
	 * ISO 3166-1 alpha-2, from the country the document's billing address resolves to, for
	 * `conditions.applicable_countries`. Null when the document names no billing address or its
	 * place chain reaches no country - either way every country condition then fails closed.
	 */
	countryCode?: string | null;
	/**
	 * The moment the discounts are asked about - the document's creation, so a line edit made
	 * later gets the campaign that was running the day the order was raised rather than today's.
	 */
	now: Date;
};

/**
 * The document's record of a discount an operator typed. `variant` scope for a line's own, `order`
 * for an order-wide one - the scope `OrderService.computeTotals` reads to break the campaign share
 * out of `discount_reduction`.
 */
function buildManualSnapshot(
	discount: ManualDiscount,
	scope: DiscountScope,
	reduction: number,
): DiscountSnapshot {
	return {
		label: lang(
			scope === DiscountScopeEnum.ORDER
				? 'order.discount.manual_order'
				: 'order.discount.manual_line',
		),
		scope: scope,
		reason: DiscountReasonEnum.SPECIAL_DISCOUNT,
		type: discount.type,
		value: discount.value,
		manual: true,
		reduction: reduction,
	};
}

/**
 * Applies discounts to a back-office document - the catalog's own, or the ones an operator typed.
 *
 * The operator states quantity and unit price; by default what comes off them is the catalog's
 * decision, the same one the storefront makes - so a campaign, a client agreement or a brand
 * promotion reaches a phone order without anybody remembering it exists. `DiscountResolutionService`
 * picks the single best rule per line and clamps it against `product_price.min_price`, so the floor
 * a market committed to holds here too.
 *
 * **A typed discount replaces the catalog's pass it stands in for, never both.** A line's own
 * manual discount takes the place of the best catalog rule for that line; an order-wide one takes
 * the place of the campaign, and still stacks on the lines as a campaign does. Both are costed with
 * the catalog's own arithmetic and clamped against the same floor - the operator decides the
 * figure, not whether the market's minimum holds. Who may type one is `OrderService`'s question.
 *
 * **A typed price still stands.** The discount is computed off whatever the operator agreed, not
 * off the list price - quoting under the catalog and then taking a percentage off that is what the
 * clamp exists to bound, and the reduction is stored beside the line rather than folded into it.
 *
 * The catalog is read in three queries whatever the document holds, for the same reason the cart
 * pass batches: a per-line lookup is an N+1 on a save an operator waits on. It duplicates the
 * variant read `OrderService.checkLines` already does, because that one answers a different
 * question and carries neither the brand nor the categories a discount targets.
 */
export class OrderDiscountService {
	constructor(private discountResolution: DiscountResolutionService) {}

	public async resolveForLines(
		lines: readonly OrderDiscountLine[],
		context: OrderDiscountContext,
		orderDiscount?: ManualDiscount | null,
	): Promise<OrderDocumentDiscount> {
		if (lines.length === 0) {
			return { lines: [], campaign: null, campaign_reduction: 0 };
		}

		const catalog = await this.loadCatalog(lines, context.currency);

		// The whole document's value before anything comes off, since `min_order_value` is a
		// condition on it - and it has to exist before the first line can be costed.
		const orderValue = roundMoney(
			lines.reduce(
				(sum, line) => sum + roundMoney(line.price * line.quantity),
				0,
			),
		);

		// The catalog's pass for every line without a typed discount, in one batch
		const catalogLines = lines.filter((line) => !line.discount);

		const resolvedLines = await this.discountResolution.resolveForLines(
			catalogLines.map((line) => ({
				clientId: context.clientId,
				countryCode: context.countryCode ?? null,
				variantId: line.variant_id,
				productId: line.product_id,
				brandId: catalog.brandByProduct.get(line.product_id) ?? null,
				categoryIds:
					catalog.categoriesByProduct.get(line.product_id) ?? [],
				quantity: line.quantity,
				unitPrice: line.price,
				exchangeRate: context.exchangeRate,
				minPrice:
					catalog.minPriceByVariant.get(line.variant_id) ?? null,
				orderValue: orderValue,
				now: context.now,
			})),
		);

		const resolvedByLine = new Map(
			catalogLines.map((line, index) => [line, resolvedLines[index]]),
		);

		const perLine: OrderLineDiscount[] = lines.map(
			(line): OrderLineDiscount => {
				if (line.discount) {
					/*
					 * No `exchangeRate`: an operator's `amount` is in the document's currency,
					 * where a catalog rule's is in the base one.
					 */
					const reduction = computeReduction(line.discount, {
						variantId: line.variant_id,
						productId: line.product_id,
						quantity: line.quantity,
						unitPrice: line.price,
						minPrice:
							catalog.minPriceByVariant.get(line.variant_id) ??
							null,
					});

					return {
						snapshots: [
							buildManualSnapshot(
								line.discount,
								DiscountScopeEnum.VARIANT,
								reduction,
							),
						],
						reduction: reduction,
					};
				}

				const resolved = resolvedByLine.get(line) ?? null;

				return {
					snapshots: resolved ? [resolved.snapshot] : null,
					reduction: resolved?.reduction ?? 0,
				};
			},
		);

		/*
		 * The order-wide pass, stacked on top of what each line already gave up - which is why
		 * the basis states both what is left on the line and how much of its floor is unspent.
		 * `min_order_value` still reads the gross `orderValue` above.
		 */
		const basis: OrderDiscountBasis[] = lines.map((line, index) => {
			const gross = roundMoney(line.price * line.quantity);
			const floor = catalog.minPriceByVariant.get(line.variant_id);
			const taken = perLine[index].reduction;

			return {
				net: roundMoney(gross - taken),
				headroom:
					floor === null || floor === undefined
						? null
						: roundMoney(
								Math.max(
									0,
									(line.price - Number(floor)) *
										line.quantity,
								) - taken,
							),
			};
		});

		const campaign = orderDiscount
			? this.applyManualOrderDiscount(orderDiscount, basis)
			: await this.discountResolution.resolveForOrder(
					{
						exchangeRate: context.exchangeRate,
						orderValue: orderValue,
						countryCode: context.countryCode ?? null,
						now: context.now,
					},
					basis,
				);

		if (campaign) {
			campaign.reductions.forEach((share, index) => {
				if (share <= 0) {
					return;
				}

				perLine[index] = {
					// The campaign's own snapshot states what it took off the document; the copy
					// landing here states this line's share of it.
					snapshots: [
						...(perLine[index].snapshots ?? []),
						{ ...campaign.snapshot, reduction: share },
					],
					reduction: roundMoney(perLine[index].reduction + share),
				};
			});
		}

		return {
			lines: perLine,
			campaign: campaign?.snapshot ?? null,
			campaign_reduction: campaign?.reduction ?? 0,
		};
	}

	/**
	 * An operator's order-wide discount, costed and apportioned the way a campaign is. No
	 * `exchangeRate` for the same reason as on a line: the amount is in the document's currency.
	 */
	private applyManualOrderDiscount(
		discount: ManualDiscount,
		basis: readonly OrderDiscountBasis[],
	): { snapshot: DiscountSnapshot; reductions: number[]; reduction: number } {
		const reductions = computeOrderReductions(discount, basis);
		const reduction = roundMoney(
			reductions.reduce((sum, value) => sum + value, 0),
		);

		return {
			snapshot: buildManualSnapshot(
				discount,
				DiscountScopeEnum.ORDER,
				reduction,
			),
			reductions: reductions,
			reduction: reduction,
		};
	}

	/**
	 * The brand, categories and price floor the lines could be discounted against.
	 *
	 * A variant with no `product_price` row in this currency simply has no floor - the operator
	 * priced the line by hand, and a market that never stated a minimum has not committed to one.
	 */
	private async loadCatalog(
		lines: readonly OrderDiscountLine[],
		currency: string,
	) {
		const variantIds = [...new Set(lines.map((line) => line.variant_id))];
		const productIds = [...new Set(lines.map((line) => line.product_id))];

		const [variants, prices, productCategories] = await Promise.all([
			dataSource.getRepository(ProductVariantEntity).find({
				where: { id: In(variantIds) },
				relations: { product: true },
			}),
			dataSource.getRepository(ProductPriceEntity).find({
				where: { variant_id: In(variantIds), currency: currency },
			}),
			dataSource.getRepository(ProductCategoryEntity).find({
				where: { product_id: In(productIds) },
			}),
		]);

		const categoriesByProduct = new Map<EntityId, EntityId[]>();

		for (const row of productCategories) {
			const list = categoriesByProduct.get(row.product_id) ?? [];

			list.push(row.category_id);
			categoriesByProduct.set(row.product_id, list);
		}

		const brandByProduct = new Map<EntityId, EntityId | null>();

		for (const variant of variants) {
			if (variant.product) {
				brandByProduct.set(
					variant.product.id,
					variant.product.brand_id,
				);
			}
		}

		return {
			minPriceByVariant: new Map(
				prices.map((price) => [price.variant_id, price.min_price]),
			),
			categoriesByProduct: categoriesByProduct,
			brandByProduct: brandByProduct,
		};
	}
}

export const orderDiscountService = new OrderDiscountService(
	discountResolutionService,
);
