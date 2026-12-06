import { createBroadcast } from '@/helpers/hook.helper';
import type { EntityId } from '@/shared/types/entity-id.type';

/**
 * What `user` tells the features that join a person's name into a cached payload, after the write
 * has committed.
 *
 * The rows pointing at a user hold the id, not the name, so a renamed account - or one deleted or
 * restored, which takes it out of or back into the join - leaves those payloads stale without one
 * of their own rows being written.
 *
 * A broadcast, because two features answer and neither depends on the other: `article` names its
 * author (name and email) on the cached page, `comment` names each commenter in its cached thread
 * pages. Each depends on `user` and registers from its bootstrap under its own name.
 *
 * Raised from `UserService.update` only when the write carries `name` or `email` - the columns a
 * reader shows. A partial write without them (email verification, a status flip from an account
 * flow) costs nothing; one that saves the whole entity (an admin edit, a password change) is
 * announced whether or not the name moved - a rare write, and an answer that finds nothing
 * cached cleans nothing.
 */

export type UserChangedPayload = {
	ids: EntityId[];
};

const userChanged = createBroadcast<UserChangedPayload>(
	'A handler failed for a changed user',
);

export const registerUserChangedHandler = userChanged.register;

/** Raised once per write, after commit; nothing without an answering feature. */
export const notifyUserChanged = userChanged.notify;
