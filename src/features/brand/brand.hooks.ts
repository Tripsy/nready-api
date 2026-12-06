import { createNotification } from '@/helpers/hook.helper';
import type { EntityId } from '@/shared/types/entity-id.type';

/**
 * What `brand` tells the features that join it into a cached payload, after the write has
 * committed.
 *
 * `product` answers: its page carries the brand's name, read through `product.brand_id`, so an
 * edit to the brand - or its deletion or restore, which takes it in or out of the join - leaves
 * every product page of that brand stale without a product row being written. It depends on
 * `brand` and registers from its bootstrap, so `brand` imports nothing of it.
 *
 * Not raised on a status change: the product page selects the brand's `id`, `name` and `slug`
 * only, so its status is not in the cached payload. Keep it that way, or raise this from
 * `updateStatus` too.
 */

export type BrandChangedPayload = {
	ids: EntityId[];
};

const brandChanged = createNotification<BrandChangedPayload>(
	'A handler failed for a changed brand',
);

export const registerBrandChangedHandler = brandChanged.register;

/** Raised once per write, after commit; nothing without an answering feature. */
export const notifyBrandChanged = brandChanged.notify;
