import { createNotification } from '@/helpers/hook.helper';
import type { EntityId } from '@/shared/types/entity-id.type';

/**
 * What `term` tells the features that join its wording into a cached payload, after the write has
 * committed.
 *
 * A term is a shared word - an attribute label or value, a variant axis, an option prompt, a tag -
 * and the rows pointing at it hold the id, not the text. A cached read that joined the text in
 * goes stale when the term is renamed, deleted (a soft-deleted term drops out of the join) or
 * restored, without one of its own rows being written. `product` answers: its page joins term
 * wording on every level. It depends on `term` and registers from its bootstrap, so `term`
 * imports nothing of it.
 *
 * `article` joins its tags as ids only, so nothing of it is stale and it does not answer.
 */

export type TermChangedPayload = {
	ids: EntityId[];
};

const termChanged = createNotification<TermChangedPayload>(
	'A handler failed for a changed term',
);

export const registerTermChangedHandler = termChanged.register;

/** Raised once per write, after commit; nothing without an answering feature. */
export const notifyTermChanged = termChanged.notify;
