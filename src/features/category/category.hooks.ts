import { createBroadcast, createNotification } from '@/helpers/hook.helper';
import type { EntityId } from '@/shared/types/entity-id.type';

/**
 * What `category` tells the features built on its tree, after the write has committed.
 *
 * A move re-roots a whole subtree, so anything derived from a category's ancestry - not from the
 * category row itself - goes stale without one of its own rows being written. `product` answers:
 * it caches the attribute definitions a set of categories inherits through the closure table
 * (`ProductCategoryAttributeService.resolveLayoutByLabel`), and bakes them into each cached
 * product page. It depends on `category` and registers from its bootstrap, so `category` imports
 * nothing of it.
 *
 * A notification: the move is committed by the time it is raised, and a failing handler is
 * logged rather than handed back to the editor as a 500 for a move that already happened.
 */

export type CategoryMovedPayload = {
	/** The moved category and every descendant - each one's ancestry changed */
	ids: EntityId[];
};

const categoryMoved = createNotification<CategoryMovedPayload>(
	'A handler failed for a moved category',
);

export const registerCategoryMovedHandler = categoryMoved.register;

/** Raised once per move, after commit; nothing without an answering feature. */
export const notifyCategoryMoved = categoryMoved.notify;

export type CategoryChangedPayload = {
	/** The categories whose wording or presence changed */
	ids: EntityId[];
};

/**
 * A category's own row seen by a reader changed: its wording (label, slug) was edited, or it was
 * deleted or restored - a soft-deleted category drops out of every join that names it.
 *
 * A broadcast, because two features bake the category into a cached page of their own and
 * neither depends on the other: `product` names a product's categories on its page, `article`
 * builds the reader's own URL from its category's slug. Each registers from its bootstrap under
 * its own name. A move is `notifyCategoryMoved` above - what it changes is the ancestry, which
 * only `product` reads.
 */
const categoryChanged = createBroadcast<CategoryChangedPayload>(
	'A handler failed for a changed category',
);

export const registerCategoryChangedHandler = categoryChanged.register;

/** Raised once per write, after commit; nothing without an answering feature. */
export const notifyCategoryChanged = categoryChanged.notify;
