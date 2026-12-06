import type Redis from 'ioredis';
import { getRedisClient } from '@/config/init-redis.config';
import { Configuration } from '@/config/settings.config';
import { getSystemLogger } from '@/providers/logger.provider';

type CacheData = unknown;
type CacheGetResults = {
	isCached: boolean;
	data: CacheData | null;
};

type CacheGetJsonResults = {
	isCached: boolean;
	json: string;
};

/** What `set` writes to Redis - JSON text for objects, arrays and strings as they are. */
type StoredData = string | number;

/**
 * An object rather than the bare promise so the rebuild can recognize its own map entry while the
 * promise is still being created. Resolves to the data and its stored form, serialized once.
 */
type InFlightRebuild = {
	promise?: Promise<{ data: CacheData; stored: StoredData | null }>;
};

/**
 * One read-through. `fetched` marks the request that ran the fetch, the only one handed the
 * original data; a hit or a follower has the stored form alone.
 */
type Loaded =
	| { fetched: true; data: CacheData; stored: StoredData | null }
	| { fetched: false; stored: StoredData | null };

/**
 * A Redis glob (`*`, `?`, `[...]`) as an anchored regular expression, so in-flight keys can be
 * matched with the same pattern `deleteByPattern` hands to `SCAN ... MATCH`.
 */
function globToRegExp(pattern: string): RegExp {
	let source = '';

	for (const char of pattern) {
		if (char === '*') {
			source += '.*';
		} else if (char === '?') {
			source += '.';
		} else if (char === '[' || char === ']') {
			source += char;
		} else {
			source += char.replace(/[.+^${}()|\\]/g, '\\$&');
		}
	}

	return new RegExp(`^${source}$`);
}

export class CacheProvider {
	/**
	 * Rebuilds running in this process, by key. When a hot entry expires under load, every
	 * request in flight misses at once; without this each one runs the full fetch (the public
	 * product listing is 5-6 queries) and the burst can queue the process past recovery. With
	 * it, the first miss per key fetches and the rest await that same promise.
	 *
	 * Per process on purpose: N processes rebuild a key at most N times, which is cheap, and a
	 * Redis lock would add a round trip to every miss plus a lock to lose on a crash.
	 *
	 * Every invalidation drops the matching entries (`forgetInFlight`), so a read arriving after
	 * a write starts its own fetch instead of joining one that began before it and would answer
	 * with the pre-write data.
	 */
	private readonly inFlight = new Map<string, InFlightRebuild>();

	constructor(private readonly cache: Redis) {}

	/**
	 * Every key is built here, so prefixing at this point covers reads, writes and the patterns
	 * handed to `deleteByPattern` alike - the invalidation helpers assemble theirs as
	 * `${buildKey(...args)}*`. An empty `redis.keyPrefix` drops out via the same filter that
	 * removes empty segments, leaving keys unprefixed.
	 */
	buildKey(...args: string[]) {
		return [Configuration.get('redis.keyPrefix'), ...args]
			.filter((arg) => arg !== '')
			.join(':');
	}

	determineTtl(ttl?: number): number {
		return ttl === undefined ? Configuration.get('cache.ttl') : ttl;
	}

	formatInputData(data: CacheData): StoredData {
		if (typeof data === 'number') {
			return data;
		}

		if (typeof data === 'boolean') {
			return data ? 'true' : 'false';
		}

		if (typeof data === 'string') {
			return data;
		}

		try {
			return JSON.stringify(data);
		} catch {
			return String(data);
		}
	}

	formatOutputData(data: CacheData): CacheData {
		if (data === null || typeof data !== 'string') {
			return data;
		}

		try {
			/*
			 * Objects, arrays and quoted strings are parsed back; a bare number is left as the
			 * string Redis returned. That is deliberate - "42" cannot be told apart from a
			 * numeric string a caller stored on purpose, so coercing it here would corrupt
			 * one to serve the other. Callers that need a number convert it themselves.
			 */
			const trimmed = data.trim();

			if (
				trimmed.startsWith('{') ||
				trimmed.startsWith('[') ||
				trimmed.startsWith('"')
			) {
				return JSON.parse(data);
			}

			return data;
		} catch {
			// Return as-is if not valid JSON
			return data;
		}
	}

	async exists(key: string): Promise<boolean> {
		try {
			const exists = await this.cache.exists(key);

			return exists === 1;
		} catch (error) {
			getSystemLogger().error(
				error,
				`Error checking existence for key: ${key}`,
			);
			return false;
		}
	}

	/**
	 * Reads `key`, or builds it with `fetchFunction` and stores it for `ttl` seconds. Concurrent
	 * misses on one key share a single rebuild - see `inFlight`.
	 */
	async get(
		key: string,
		fetchFunction: () => Promise<CacheData>,
		ttl?: number,
	): Promise<CacheGetResults> {
		const resolvedTtl = this.determineTtl(ttl);

		if (resolvedTtl === 0) {
			return { isCached: false, data: await fetchFunction() };
		}

		const loaded = await this.load(key, fetchFunction, resolvedTtl);

		if (loaded.fetched) {
			return { isCached: false, data: loaded.data };
		}

		/*
		 * A hit, or a follower of someone else's rebuild: parsed from the stored form, so no
		 * two responses share one mutable object.
		 */
		return {
			isCached: true,
			data:
				loaded.stored === null
					? null
					: this.formatOutputData(loaded.stored),
		};
	}

	/**
	 * `get` for a payload that goes straight into a response: answers the JSON text itself, so a
	 * hit is never parsed only for `res.json` to serialize it back - on the cached product
	 * listing that round trip was ~5% of busy CPU. Pair it with `OutputWrapper.json()`.
	 *
	 * `fetchFunction` has to return an object or an array (or null): the text is what `set` stores
	 * for those, and a bare string would come back unquoted. Shares keys and rebuilds with `get`.
	 *
	 * `ttlCap` answers a moment the entry must not outlive - a change that will land with no write
	 * to clean it, such as a VAT rate dated ahead. Asked on a miss only, alongside the fetch, so a
	 * hit pays nothing for it; `null` leaves `ttl` as is.
	 */
	async getJson(
		key: string,
		fetchFunction: () => Promise<object | null>,
		ttl?: number,
		ttlCap?: () => Promise<Date | null>,
	): Promise<CacheGetJsonResults> {
		const resolvedTtl = this.determineTtl(ttl);

		if (resolvedTtl === 0) {
			return {
				isCached: false,
				json: JSON.stringify(await fetchFunction()),
			};
		}

		const loaded = await this.load(key, fetchFunction, resolvedTtl, ttlCap);

		return {
			isCached: !loaded.fetched,
			json: loaded.stored === null ? 'null' : String(loaded.stored),
		};
	}

	/**
	 * The read-through both `get` and `getJson` stand on. A hit answers the stored text; a miss
	 * joins the rebuild in flight for the key or starts one, and only the request that started
	 * it is told `fetched` and handed the original data.
	 */
	private async load(
		key: string,
		fetchFunction: () => Promise<CacheData>,
		ttl: number,
		ttlCap?: () => Promise<Date | null>,
	): Promise<Loaded> {
		let cachedData: string | null = null;

		try {
			cachedData = await this.cache.get(key);
		} catch (error) {
			getSystemLogger().error(
				error,
				`Error fetching cache for key: ${key}`,
			);
		}

		if (cachedData) {
			return { fetched: false, stored: cachedData };
		}

		/*
		 * Checked and registered with no `await` in between, so of the requests that missed
		 * together exactly one becomes the leader.
		 */
		const pending = this.inFlight.get(key);

		if (pending?.promise) {
			/*
			 * A failed rebuild fails its followers too - retrying each on its own would bring
			 * the burst straight back.
			 */
			const { stored } = await pending.promise;

			return { fetched: false, stored };
		}

		const rebuild: InFlightRebuild = {};

		rebuild.promise = (async () => {
			const [data, capAt] = await Promise.all([
				fetchFunction(),
				ttlCap ? ttlCap() : Promise.resolve(null),
			]);
			const stored = data === null ? null : this.formatInputData(data);

			/*
			 * Stored only while still registered: an invalidation that landed during the
			 * fetch dropped it, and writing now would put the pre-write data back under a key
			 * the writer just cleared.
			 */
			if (stored !== null && this.inFlight.get(key) === rebuild) {
				await this.write(key, stored, this.capTtl(ttl, capAt));
			}

			return { data, stored };
		})();

		this.inFlight.set(key, rebuild);

		try {
			const { data, stored } = await rebuild.promise;

			return { fetched: true, data, stored };
		} finally {
			// Only its own entry - an invalidation may have dropped it and a newer rebuild taken the key
			if (this.inFlight.get(key) === rebuild) {
				this.inFlight.delete(key);
			}
		}
	}

	/**
	 * `ttl`, shortened so the entry expires by `capAt`. A moment already past keeps one second
	 * rather than writing nothing: the caller asked for the entry, and the next miss re-reads it.
	 */
	private capTtl(ttl: number, capAt: Date | null): number {
		if (!capAt) {
			return ttl;
		}

		const untilCap = Math.ceil((capAt.getTime() - Date.now()) / 1000);

		return Math.min(ttl, Math.max(1, untilCap));
	}

	/**
	 * Drops the in-flight rebuilds an invalidation covers. The rebuild itself keeps running for
	 * whoever already awaits it; only later readers are kept off it.
	 */
	private forgetInFlight(matches: (key: string) => boolean): void {
		for (const key of this.inFlight.keys()) {
			if (matches(key)) {
				this.inFlight.delete(key);
			}
		}
	}

	async set(key: string, data: CacheData, ttl?: number) {
		const resolvedTtl = this.determineTtl(ttl);

		/*
		 * Redis rejects `EX 0` outright ("ERR invalid expire time in 'set' command"), and the
		 * catch in `write` would turn that into a silent no-op with only a log line. A resolved
		 * TTL of 0 means caching is switched off - `get()` already reads it that way - so skip
		 * the write rather than issue one that cannot succeed. `CACHE_TTL=0` is the supported way
		 * to turn caching off for an environment, which is why the setting keeps an explicit 0
		 * rather than falling back.
		 */
		if (resolvedTtl <= 0 || data === null) {
			return;
		}

		await this.write(key, this.formatInputData(data), resolvedTtl);
	}

	/** Stores already-serialized data; `ttl` is resolved and positive. */
	private async write(
		key: string,
		stored: string | number,
		ttl: number,
	): Promise<void> {
		try {
			await this.cache.set(key, stored, 'EX', ttl);
		} catch (error) {
			getSystemLogger().error(
				error,
				`Error setting cache for key: ${key}`,
			);
		}
	}

	async delete(key: string): Promise<void> {
		this.forgetInFlight((candidate) => candidate === key);

		try {
			await this.cache.del(key);
		} catch (error) {
			getSystemLogger().error(
				error,
				`Error deleting cache for key: ${key}`,
			);
		}
	}

	/**
	 * Delete multiple cache entries by pattern.
	 * @param pattern - The pattern to match cache keys.
	 *
	 * ex: pattern = user:* > user:1, user:2
	 */
	async deleteByPattern(pattern: string): Promise<void> {
		const matcher = globToRegExp(pattern);

		this.forgetInFlight((key) => matcher.test(key));

		try {
			let cursor = '0';

			do {
				// Scan for matching keys in small batches
				const [nextCursor, keys] = await this.cache.scan(
					cursor,
					'MATCH',
					pattern,
					'COUNT',
					100,
				);
				cursor = nextCursor;

				if (keys.length > 0) {
					const pipeline = this.cache.pipeline();

					keys.forEach((key) => {
						pipeline.del(key);
					});

					await pipeline.exec();
				}
			} while (cursor !== '0'); // Continue until all keys are scanned
		} catch (error) {
			getSystemLogger().error(
				error,
				`Error deleting cache with pattern: ${pattern}`,
			);
		}
	}

	/**
	 * Drops every key under `<namespace>:<ident>:…` for a set of idents, in a single scan.
	 *
	 * `MATCH` takes one glob, so N idents through `deleteByPattern` is N full passes over the
	 * keyspace - a bulk delete of a few thousand rows would scan it a few thousand times. One
	 * wide pass filtered in the client trades a narrower `MATCH` for a constant number of round
	 * trips, which is the better deal past a single ident.
	 *
	 * The ident is matched as a whole key **segment**, not a prefix: asking for `4` must not take
	 * `40` with it. The stored prefix is sliced off first rather than splitting the whole key,
	 * because `redis.keyPrefix` is configurable and may itself contain a colon.
	 */
	async deleteByIdents(namespace: string, idents: string[]): Promise<void> {
		if (idents.length === 0) {
			return;
		}

		const wanted = new Set(idents);
		const prefix = `${this.buildKey(namespace)}:`;

		const coversKey = (key: string): boolean => {
			if (!key.startsWith(prefix)) {
				return false;
			}

			const rest = key.slice(prefix.length);
			const boundary = rest.indexOf(':');

			return wanted.has(boundary === -1 ? rest : rest.slice(0, boundary));
		};

		this.forgetInFlight(coversKey);

		try {
			let cursor = '0';

			do {
				const [nextCursor, keys] = await this.cache.scan(
					cursor,
					'MATCH',
					`${prefix}*`,
					'COUNT',
					100,
				);
				cursor = nextCursor;

				const matched = keys.filter(coversKey);

				if (matched.length > 0) {
					const pipeline = this.cache.pipeline();

					matched.forEach((key) => {
						pipeline.del(key);
					});

					await pipeline.exec();
				}
			} while (cursor !== '0');
		} catch (error) {
			getSystemLogger().error(
				error,
				`Error deleting cache for "${namespace}" idents: ${idents.join(', ')}`,
			);
		}
	}
}

class MockCacheProvider extends CacheProvider {
	constructor() {
		// Passing a dummy Redis, which will not be used
		super({} as Redis);
	}

	async exists(_key: string): Promise<boolean> {
		return false;
	}

	async get(
		_key: string,
		fetchFunction: () => Promise<CacheData>,
		_ttl?: number,
	): Promise<CacheGetResults> {
		const data = await fetchFunction();

		return {
			isCached: false,
			data,
		};
	}

	async getJson(
		_key: string,
		fetchFunction: () => Promise<object | null>,
		_ttl?: number,
	): Promise<CacheGetJsonResults> {
		return {
			isCached: false,
			json: JSON.stringify(await fetchFunction()),
		};
	}

	async set(_key: string, _data: CacheData, _ttl?: number): Promise<void> {
		// intentionally no-op
	}

	async delete(_key: string): Promise<void> {
		// intentionally no-op
	}

	async deleteByPattern(_pattern: string): Promise<void> {
		// intentionally no-op
	}

	async deleteByIdents(_namespace: string, _idents: string[]): Promise<void> {
		// intentionally no-op
	}

	// Kept identical to the real provider's: the mock stores nothing, but two divergent key
	// builders is exactly the drift that bites later.
	buildKey(...args: string[]): string {
		return [Configuration.get('redis.keyPrefix'), ...args]
			.filter((arg) => arg !== '')
			.join(':');
	}
}

export const cacheProvider = Configuration.isEnvironment('test')
	? new MockCacheProvider()
	: new CacheProvider(getRedisClient());
