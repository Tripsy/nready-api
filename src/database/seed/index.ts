import { discountTargetSeed } from '@/database/seed/discount-target.seed';
import type { SeedDefinition } from '@/database/seed/seed.helper';
import { bootstrapSeeds } from '@/database/seed/seed.runner';
import { addressSeed } from '@/features/address/database/address.seed';
import { articleSeed } from '@/features/article/database/article.seed';
import { brandSeed } from '@/features/brand/database/brand.seed';
import { carrierSeed } from '@/features/carrier/database/carrier.seed';
import { cartSeed } from '@/features/cart/database/cart.seed';
import { cashFlowSeed } from '@/features/cash-flow/database/cash-flow.seed';
import { categorySeed } from '@/features/category/database/category.seed';
import { clientSeed } from '@/features/client/database/client.seed';
import { clientAddressSeed } from '@/features/client-address/database/client-address.seed';
import { clientLedgerSeed } from '@/features/client-ledger/database/client-ledger.seed';
import { commentSeed } from '@/features/comment/database/comment.seed';
import { complaintSeed } from '@/features/complaint/database/complaint.seed';
import { discountSeed } from '@/features/discount/database/discount.seed';
import { documentSeriesSeed } from '@/features/document-series/database/document-series.seed';
import { grnSeed } from '@/features/grn/database/grn.seed';
import { imageSeed } from '@/features/image/database/image.seed';
import { invoiceSeed } from '@/features/invoice/database/invoice.seed';
import { orderSeed } from '@/features/order/database/order.seed';
import { orderReturnSeed } from '@/features/order-return/database/order-return.seed';
import { placeSeed } from '@/features/place/database/place.seed';
import { productSeed } from '@/features/product/database/product.seed';
import { ratingSeed } from '@/features/rating/database/rating.seed';
import { reviewSeed } from '@/features/review/database/review.seed';
import { shippingSeed } from '@/features/shipping/database/shipping.seed';
import { subscriptionSeed } from '@/features/subscription/database/subscription.seed';
import { subscriptionPlanSeed } from '@/features/subscription/database/subscription-plan.seed';
import { termSeed } from '@/features/term/database/term.seed';
import { userSeed } from '@/features/user/database/user.seed';
import { vendorSeed } from '@/features/vendor/database/vendor.seed';
import { warehouseSeed } from '@/features/warehouse/database/warehouse.seed';
import { stockAdjustmentSeed } from '@/features/warehouse-movement/database/stock-adjustment.seed';
import { warehouseMovementSeed } from '@/features/warehouse-movement/database/warehouse-movement.seed';

/**
 * Declaration order is the foreign-key order and is not arbitrary: `place → address`, and
 * a seed reads the ids of its parents, so moving one earlier makes it find nothing.
 *
 * The `permission` and `template` seeds are not listed. They are reference data with
 * wipe-and-insert semantics, not demo volume, and are run on their own - as is
 * `account/database/admin.seed.ts`, which is keyed to `ADMIN_EMAIL`/`ADMIN_PASSWORD` and
 * would make `pnpm run seed` require an environment to be configured. Demo data seeds no
 * administrator, so run it before signing in to a fresh database.
 */
const seeds: readonly SeedDefinition[] = [
	// No parents; the documents that draw from it are seeded later
	documentSeriesSeed,
	placeSeed,
	addressSeed,
	brandSeed,
	carrierSeed,
	// Reads address ids
	warehouseSeed,
	categorySeed,
	vendorSeed,
	userSeed,
	// Reads user ids - most clients are linked to the account that holds them
	clientSeed,
	// Reads client and address ids - a client address points at an existing address
	clientAddressSeed,
	termSeed,
	// Reads category, term, brand ids; seeds the category attribute definitions
	// its products answer to before the products themselves
	productSeed,
	// Reads warehouse, supplier and stock-tracked variant ids; allocates its numbers from the `NIR`
	// series, and confirming re-averages `product_variant.cost_price` - so it follows `productSeed`
	grnSeed,
	discountSeed,
	// Reads discount ids alongside client, category and brand ids
	discountTargetSeed,
	// Reads category, term and user ids
	articleSeed,
	// Reads article ids; the files it names are fetched separately (see the seed)
	imageSeed,
	// Reads article and user ids
	ratingSeed,
	// Reads article and user ids; replies are inserted after the roots they hang from
	commentSeed,
	// Reads article, comment and user ids
	complaintSeed,
	// Reads product variant, product option and user ids; the lines cite variants, so it has to
	// follow `productSeed`
	cartSeed,
	// Reads client ids and priced product variants; allocates its numbers from the `ORD` series,
	// so it has to follow `documentSeriesSeed` as well
	orderSeed,
	// Reads orders with their lines, plus warehouse, carrier and client address ids - so it has to
	// follow `orderSeed`, `warehouseSeed` and `clientAddressSeed`
	shippingSeed,
	// Reads the receipts `grnSeed` confirmed and canceled and the orders `orderSeed` placed - seeds
	// run without the bootstraps that would have posted their movements and reservations, so both
	// are backfilled
	warehouseMovementSeed,
	// Its general movements have no parents, but the payment request it raises per pending order
	// is priced off that order's lines *and* its delivery - so it follows `orderSeed` and
	// `shippingSeed`, and still precedes the `invoiceSeed` that settles against its movements
	cashFlowSeed,
	// Reads the confirmed and completed orders with their lines, plus the client behind each and
	// the completed incoming movements its allocations settle against - so it follows `orderSeed`
	// and `cashFlowSeed`; allocates its numbers from the `INV` series
	invoiceSeed,
	// Writes the ledger entries the issued documents and the completed client movements imply -
	// so it follows `invoiceSeed` and `cashFlowSeed`
	clientLedgerSeed,
	// Reads product, product variant and user ids, and the completed orders a verified review
	// names - so it has to follow `orderSeed`
	reviewSeed,
	// Reads the deliveries `shippingSeed` marked delivered and warehouse ids, writes return
	// movements through `ShippingService`, and allocates from the `RMA` series - so it follows
	// `shippingSeed` and `documentSeriesSeed`
	orderReturnSeed,
	// Reads the variants sold on confirmed and completed orders - so it follows `orderSeed`
	subscriptionPlanSeed,
	// Reads the plans and the order lines that bought their variants, with each order's client;
	// allocates its numbers from the `S` series - so it follows `subscriptionPlanSeed`
	subscriptionSeed,
	// Writes off and counts the receipts' lots through `StockAdjustmentService`, touching only sites
	// with slack over every reservation - so it runs last, after every seed that promises or ships
	// stock
	stockAdjustmentSeed,
];

function resolveSeeds(
	requested: string | undefined,
): readonly SeedDefinition[] {
	if (!requested) {
		return seeds;
	}

	const match = seeds.find((seed) => seed.name === requested);

	if (!match) {
		const available = seeds.map((seed) => seed.name).join(', ');

		throw new Error(`Unknown seed "${requested}". Available: ${available}`);
	}

	return [match];
}

try {
	const selected = resolveSeeds(process.argv[2]);

	const summaries = await bootstrapSeeds(selected, 'seed.orchestrator');

	const inserted = summaries.reduce(
		(total, summary) => total + summary.inserted,
		0,
	);

	console.info(
		`Seeding finished - ${inserted} row(s) inserted across ${summaries.length} entit${summaries.length === 1 ? 'y' : 'ies'} ✅`,
	);

	process.exit(0);
} catch (error) {
	console.error('Seeding failed:', error);
	process.exit(1);
}
