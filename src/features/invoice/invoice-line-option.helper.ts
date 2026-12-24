import type { InvoiceLineOption } from '@/features/invoice/invoice-line.entity';
import type { ProductOptionSnapshot } from '@/features/product/product-option.entity';
import { roundMoney } from '@/helpers/shop.helper';

/** The same options by name only, for a price they no longer explain. */
export function withoutOptionAmounts(
	options: readonly InvoiceLineOption[] | null | undefined,
): InvoiceLineOption[] | null {
	return (
		options?.map((option) => ({ ...option, price_delta: null })) ?? null
	);
}

/**
 * The options of an order line as its document states them. The amounts are left out when they add
 * up to more than `unitPrice`, as a part cannot read larger than the whole: an operator may agree a
 * price below the catalog's, and a bundle header is billed at 0, its components carrying the money.
 */
export function toInvoiceLineOptions(
	snapshots: readonly ProductOptionSnapshot[] | null | undefined,
	unitPrice: number,
): InvoiceLineOption[] | null {
	if (!snapshots || snapshots.length === 0) {
		return null;
	}

	const options = snapshots.map(
		(snapshot): InvoiceLineOption => ({
			label: snapshot.label,
			price_delta: Number(snapshot.price_delta),
		}),
	);

	const total = roundMoney(
		options.reduce((sum, option) => sum + (option.price_delta ?? 0), 0),
	);

	return total > unitPrice ? withoutOptionAmounts(options) : options;
}
