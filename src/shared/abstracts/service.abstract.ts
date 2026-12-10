import {
	type EntityManager,
	type EntityTarget,
	type ObjectLiteral,
	QueryFailedError,
} from 'typeorm';
import dataSource from '@/config/data-source.config';
import { eventEmitter } from '@/config/event.config';
import { lang } from '@/config/message.setup';
import { BadRequestError, CustomError } from '@/exceptions';
import { cacheProvider } from '@/providers/cache.provider';
import type { StatusTransitions } from '@/shared/types/common.type';
import type { EntityId } from '@/shared/types/entity-id.type';

export type EntityWithCache = {
	NAME: string;
	HAS_CACHE: boolean;
};

/**
 * Drops an entity's cached entries.
 *
 * **Cache invalidation belongs to the service and the repository terminals, never to a TypeORM
 * subscriber.** A row-level hook cannot do this job for two reasons:
 *
 * 1. *It fires per row.* Saving three translations broadcasts three identical cleans, each a full
 *    Redis SCAN over the same keyspace, all but the first finding nothing. The service knows the
 *    write was one operation on one article; the row-level hook cannot.
 * 2. *It fires inside the transaction.* A concurrent reader can slip between the subscriber's
 *    DELETE and the COMMIT, refill the cache from a snapshot that is about to be superseded, and
 *    leave it stale with no further write coming to correct it. Cleaning after commit closes that
 *    window; no amount of deduplication downstream can.
 *
 * **Awaited inside the request**, so the write is readable by whoever made it - the dashboard
 * re-reads an entry the moment its form submit resolves, and a clean handed to a background task
 * would let that read be answered with the entry it just replaced.
 *
 * Call it **after** the transaction commits. Inside one it reintroduces reason 2 exactly.
 *
 * @param {EntityWithCache} entity - Entity class whose `NAME` prefixes the cache keys
 * @param {number} id - Row whose keys should be dropped
 */
export async function cleanEntityCache(
	entity: EntityWithCache,
	id: EntityId,
): Promise<void> {
	return cleanEntityCacheBy(entity, id);
}

/**
 * The same, for a keyspace addressed by something other than the row id.
 *
 * `template` is the case this exists for: it is read by `label`/`language`/`type` at render time,
 * so an id-keyed clean leaves that lookup serving the old body until its TTL. Everything else in
 * the codebase keys on the id, and should keep doing so - a segment order that puts a literal
 * before the id (`<entity>:some-group:<id>`) is unreachable by `cleanEntityCache` and has silently
 * outlived its writes before.
 */
export async function cleanEntityCacheBy(
	entity: EntityWithCache,
	...segments: (string | number)[]
): Promise<void> {
	if (!entity.HAS_CACHE || segments.length === 0) {
		return;
	}

	await cacheProvider.deleteByPattern(
		`${cacheProvider.buildKey(entity.NAME, ...segments.map(String))}*`,
	);
}

/**
 * The same for many rows at once, in a single pass over the keyspace.
 *
 * A loop of `cleanEntityCache` is a full SCAN per id, so a bulk delete of a few thousand rows would
 * scan the keyspace a few thousand times. One ident stays on the narrow `MATCH` - cheaper when
 * Redis can skip most of the keyspace - and anything more goes wide and filters in the client.
 */
export async function cleanEntityCacheMany(
	entity: EntityWithCache,
	ids: EntityId[],
): Promise<void> {
	if (!entity.HAS_CACHE || ids.length === 0) {
		return;
	}

	if (ids.length === 1) {
		return cleanEntityCacheBy(entity, ids[0]);
	}

	await cacheProvider.deleteByIdents(
		entity.NAME,
		ids.map((id) => id.toString()),
	);
}

export function assertValidStatusTransition<S extends string>(
	statusTransitions: StatusTransitions<S>,
	currentStatus: S,
	newStatus: S,
) {
	if (currentStatus === newStatus) {
		throw new BadRequestError(
			lang('shared.error.status_unchanged', { status: newStatus }),
		);
	}

	const allowed = statusTransitions[currentStatus] || [];

	if (!allowed.includes(newStatus)) {
		throw new CustomError(
			409,
			lang('shared.error.status_update_not_allowed', {
				currentStatus: currentStatus,
				newStatus: newStatus,
			}),
		);
	}
}

/** An entity class a row of which can be merged into another through `replaceEntity`. */
type ReplaceableEntity = EntityWithCache & (new () => ObjectLiteral);

/** Cache entries a re-point has left stale, dropped by `replaceEntity` once the merge commits. */
export type ReplaceTouchedCache = {
	entity: EntityWithCache;
	ids: EntityId[];
};

/**
 * Re-points the rows holding a reference `getReferences` cannot see, inside the merge's
 * transaction, and returns the cache entries those rows leave stale.
 */
export type ReplaceReferenceHandler = (
	manager: EntityManager,
	id: EntityId,
	replacementId: EntityId,
) => Promise<ReplaceTouchedCache[]>;

/** Handlers per replaced entity `NAME`, each keyed by the feature that registered it. */
const replaceReferenceHandlers = new Map<
	string,
	Map<string, ReplaceReferenceHandler>
>();

/**
 * Registers a reference with no `ManyToOne` behind it - a polymorphic `(type, entity_id)` pair -
 * so `replaceEntity` moves those rows too. The owning feature registers from its
 * `*.bootstrap.ts`, for the same reason `getReferences` reads metadata: this layer must not
 * import the features that point at the replaced entity.
 *
 * Registering again under the same `source` replaces the handler, so a reload does not stack
 * copies. Bootstrap is skipped in `test`, so a test relying on a handler registers it itself.
 */
export function registerReplaceReference(
	entityName: string,
	source: string,
	handler: ReplaceReferenceHandler,
): void {
	const handlers =
		replaceReferenceHandlers.get(entityName) ??
		new Map<string, ReplaceReferenceHandler>();

	handlers.set(source, handler);
	replaceReferenceHandlers.set(entityName, handlers);
}

/**
 * Every `ManyToOne` aimed at `entity`, read from the entity metadata rather than listed by the
 * caller: the features holding those references depend on `entity`, not the other way round,
 * so naming them would invert that - and a feature that adds a reference later is covered
 * without touching the replace.
 */
function getReferences(
	entity: ReplaceableEntity,
	keep: readonly EntityTarget<ObjectLiteral>[],
): { target: EntityTarget<ObjectLiteral>; column: string }[] {
	return dataSource.entityMetadatas
		.filter((metadata) => !keep.includes(metadata.target))
		.flatMap((metadata) =>
			metadata.manyToOneRelations
				.filter(
					(relation) =>
						relation.inverseEntityMetadata.target === entity,
				)
				.flatMap((relation) =>
					relation.joinColumns.map((joinColumn) => ({
						target: metadata.target,
						column: joinColumn.propertyName,
					})),
				),
		);
}

/**
 * Re-points one soft-deleted row inside its own savepoint. A unique index that is not partial on
 * `deleted_at IS NULL` covers deleted rows too, and can clash here: the deleted row is typically
 * a duplicate already merged into a live row the replacement holds. That row stays on the
 * replaced entry instead - restoring it would collide with the live one anyway - so the merge
 * itself goes through.
 *
 * @returns whether the row was moved
 */
async function repointDeleted(
	manager: EntityManager,
	reference: { target: EntityTarget<ObjectLiteral>; column: string },
	row: ObjectLiteral,
	replacementId: EntityId,
): Promise<boolean> {
	try {
		// Nested in the outer transaction, so TypeORM issues a SAVEPOINT: a violation rolls
		// back this row alone, not the merge
		await manager.transaction((nested) =>
			nested.getRepository(reference.target).save({
				...row,
				[reference.column]: replacementId,
			}),
		);

		return true;
	} catch (error) {
		// `RepositoryAbstract.isUniqueViolation` imports this module, so the check is inline
		if (
			error instanceof QueryFailedError &&
			(error.driverError as { code?: string } | undefined)?.code ===
				'23505'
		) {
			return false;
		}

		throw error;
	}
}

/**
 * Merges a duplicate row into `replacementId`: every row pointing at `entry` (soft-deleted ones
 * included, so a restored row does not come back holding a dead reference - except one a
 * unique index refuses, see `repointDeleted`) is re-pointed, then
 * `entry` is soft-deleted. One transaction, so a failure leaves both rows as they were. The
 * caller has already checked that the two rows exist and may be merged.
 *
 * Rows are loaded and saved rather than changed with one `UPDATE ... WHERE`: a bulk update
 * bypasses the subscribers, and each re-pointed row should leave its own history entry. The
 * cost is a query per row, which suits a merge of duplicates typed by hand.
 *
 * `keep` lists tables whose rows belong to `entry` rather than merely pointing at it (a place's
 * translated contents): they stay with the replaced row instead of moving, where they would
 * duplicate what the replacement already holds.
 *
 * References with no `ManyToOne` behind them move through the handlers registered with
 * `registerReplaceReference`, in the same transaction.
 *
 * Emits `entityReplaced` after commit, for state kept outside the entity cache - this layer
 * cannot reach it without importing the features that own it.
 */
export async function replaceEntity(
	entity: ReplaceableEntity,
	entry: ObjectLiteral & { id: EntityId },
	replacementId: EntityId,
	keep: readonly EntityTarget<ObjectLiteral>[] = [],
): Promise<void> {
	const replaced = await dataSource.transaction(async (manager) => {
		const touched = new Map<EntityTarget<ObjectLiteral>, EntityId[]>();

		for (const reference of getReferences(entity, keep)) {
			const repository = manager.getRepository(reference.target);

			const rows = await repository.find({
				where: { [reference.column]: entry.id },
				withDeleted: true,
			});

			if (rows.length === 0) {
				continue;
			}

			const live = rows.filter((row) => row.deleted_at == null);
			const deleted = rows.filter((row) => row.deleted_at != null);

			// A live row that clashes is a real conflict: it fails the whole merge
			await repository.save(
				live.map((row) => ({
					...row,
					[reference.column]: replacementId,
				})),
			);

			const moved = [...live];

			for (const row of deleted) {
				if (
					await repointDeleted(manager, reference, row, replacementId)
				) {
					moved.push(row);
				}
			}

			touched.set(reference.target, [
				...(touched.get(reference.target) ?? []),
				...moved.map((row) => row.id as EntityId),
			]);
		}

		const handled: ReplaceTouchedCache[] = [];

		for (const handler of replaceReferenceHandlers
			.get(entity.NAME)
			?.values() ?? []) {
			handled.push(...(await handler(manager, entry.id, replacementId)));
		}

		await manager.getRepository(entity).softRemove(entry);

		return { touched, handled };
	});

	// After commit, see `cleanEntityCache`. A cached read of a re-pointed row embeds the
	// reference, so those go along with the replaced row itself
	await cleanEntityCache(entity, entry.id);

	for (const [target, ids] of replaced.touched) {
		// `EntityTarget` may be a string or a schema, so the statics are read defensively -
		// the same call as `RepositoryAbstract.cleanCache`
		const statics = target as Partial<EntityWithCache>;

		if (statics.NAME && statics.HAS_CACHE) {
			await cleanEntityCacheMany(
				{ NAME: statics.NAME, HAS_CACHE: true },
				[...new Set(ids)],
			);
		}
	}

	for (const { entity: owner, ids } of replaced.handled) {
		await cleanEntityCacheMany(owner, [...new Set(ids)]);
	}

	eventEmitter.emit('entityReplaced', {
		entity: entity.NAME,
		id: entry.id,
		replacement_id: replacementId,
	});
}
