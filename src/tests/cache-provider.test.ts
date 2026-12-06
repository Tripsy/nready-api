import { expect, jest } from '@jest/globals';
import type Redis from 'ioredis';
import { CacheProvider } from '@/providers/cache.provider';

/**
 * `CacheProvider.get` coalesces concurrent misses per key: when a hot entry expires under load,
 * one request rebuilds it and the rest await that rebuild instead of each running the fetch.
 * These pin that, and that an invalidation keeps a later reader off a rebuild that began before
 * the write.
 */

type Deferred<T> = {
	promise: Promise<T>;
	resolve: (value: T) => void;
	reject: (error: Error) => void;
};

function deferred<T>(): Deferred<T> {
	let resolve!: (value: T) => void;
	let reject!: (error: Error) => void;

	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});

	return { promise, resolve, reject };
}

function buildProvider() {
	const store = new Map<string, string>();
	const ttls = new Map<string, number>();

	const fake = {
		get: async (key: string) => store.get(key) ?? null,
		set: async (
			key: string,
			value: string,
			_mode?: string,
			ttl?: number,
		) => {
			store.set(key, String(value));

			if (ttl !== undefined) {
				ttls.set(key, ttl);
			}

			return 'OK';
		},
		del: async (key: string) => (store.delete(key) ? 1 : 0),
		scan: async () => ['0', [...store.keys()]],
		pipeline: () => {
			const queued: string[] = [];

			return {
				del: (key: string) => {
					queued.push(key);
				},
				exec: async () => {
					for (const key of queued) {
						store.delete(key);
					}

					return [];
				},
			};
		},
	};

	return {
		provider: new CacheProvider(fake as unknown as Redis),
		store,
		ttls,
	};
}

describe('CacheProvider.get', () => {
	const ttl = 30;

	it('runs one fetch for concurrent misses on the same key', async () => {
		const { provider, store } = buildProvider();
		const key = provider.buildKey('product', 'public-list', 'en');
		const pending = deferred<{ entries: number[] }>();
		const fetch = jest.fn(() => pending.promise);

		const requests = Array.from({ length: 5 }, () =>
			provider.get(key, fetch, ttl),
		);

		pending.resolve({ entries: [1, 2] });

		const results = await Promise.all(requests);

		expect(fetch).toHaveBeenCalledTimes(1);
		expect(results.map((result) => result.data)).toEqual(
			Array(5).fill({ entries: [1, 2] }),
		);
		expect(store.get(key)).toBe(JSON.stringify({ entries: [1, 2] }));
	});

	it('gives each follower its own copy of the data', async () => {
		const { provider } = buildProvider();
		const key = provider.buildKey('product', 'public-list', 'en');
		const pending = deferred<{ entries: number[] }>();

		const leader = provider.get(key, () => pending.promise, ttl);
		const follower = provider.get(key, () => pending.promise, ttl);

		pending.resolve({ entries: [1] });

		const [leaderResult, followerResult] = await Promise.all([
			leader,
			follower,
		]);

		expect(followerResult.data).toEqual(leaderResult.data);
		expect(followerResult.data).not.toBe(leaderResult.data);
	});

	it('does not coalesce different keys', async () => {
		const { provider } = buildProvider();
		const fetch = jest.fn(async () => ({ ok: true }));

		await Promise.all([
			provider.get(provider.buildKey('product', 'a'), fetch, ttl),
			provider.get(provider.buildKey('product', 'b'), fetch, ttl),
		]);

		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it('fails the followers with the leader and lets the next miss fetch again', async () => {
		const { provider } = buildProvider();
		const key = provider.buildKey('product', 'public-list', 'en');
		const pending = deferred<unknown>();

		const leader = provider.get(key, () => pending.promise, ttl);
		const follower = provider.get(key, () => pending.promise, ttl);

		pending.reject(new Error('database down'));

		await expect(leader).rejects.toThrow('database down');
		await expect(follower).rejects.toThrow('database down');

		const retry = jest.fn(async () => ({ ok: true }));

		await provider.get(key, retry, ttl);

		expect(retry).toHaveBeenCalledTimes(1);
	});

	it('keeps a reader arriving after an invalidation off the earlier rebuild', async () => {
		const { provider, store } = buildProvider();
		const key = provider.buildKey('product', 'public-list', 'en');
		const before = deferred<{ label: string }>();

		const staleFetch = jest.fn(() => before.promise);
		const stale = provider.get(key, staleFetch, ttl);

		// Past the Redis miss, so the rebuild is registered and its fetch running
		while (staleFetch.mock.calls.length === 0) {
			await new Promise((resolve) => setImmediate(resolve));
		}

		await provider.deleteByPattern(`${provider.buildKey('product')}*`);

		const fresh = jest.fn(async () => ({ label: 'after' }));
		const afterWrite = await provider.get(key, fresh, ttl);

		before.resolve({ label: 'before' });
		await stale;

		expect(fresh).toHaveBeenCalledTimes(1);
		expect(afterWrite.data).toEqual({ label: 'after' });
		// The rebuild that began before the write must not put its data back
		expect(store.get(key)).toBe(JSON.stringify({ label: 'after' }));
	});

	it('serves a stored entry without fetching', async () => {
		const { provider, store } = buildProvider();
		const key = provider.buildKey('brand', 'list');

		store.set(key, JSON.stringify([1, 2, 3]));

		const fetch = jest.fn(async () => []);
		const result = await provider.get(key, fetch, ttl);

		expect(fetch).not.toHaveBeenCalled();
		expect(result).toEqual({ isCached: true, data: [1, 2, 3] });
	});
});

describe('CacheProvider.getJson', () => {
	const ttl = 30;

	it('answers a hit with the stored text, unparsed', async () => {
		const { provider, store } = buildProvider();
		const key = provider.buildKey('product', 'public-list', 'en');
		const stored = '{"entries":[1,2],"note":"kept byte for byte"}';

		store.set(key, stored);

		const fetch = jest.fn(async () => ({}));
		const result = await provider.getJson(key, fetch, ttl);

		expect(fetch).not.toHaveBeenCalled();
		expect(result).toEqual({ isCached: true, json: stored });
	});

	it('serializes a miss once and stores that same text', async () => {
		const { provider, store } = buildProvider();
		const key = provider.buildKey('product', 'public-list', 'en');

		const result = await provider.getJson(key, async () => ({ a: 1 }), ttl);

		expect(result).toEqual({ isCached: false, json: '{"a":1}' });
		expect(store.get(key)).toBe('{"a":1}');
	});

	it('shares one rebuild with get on the same key', async () => {
		const { provider } = buildProvider();
		const key = provider.buildKey('product', 'public-list', 'en');
		const pending = deferred<{ a: number }>();
		const fetch = jest.fn(() => pending.promise);

		const asJson = provider.getJson(key, fetch, ttl);
		const asData = provider.get(key, fetch, ttl);

		pending.resolve({ a: 1 });

		expect(await asJson).toEqual({ isCached: false, json: '{"a":1}' });
		expect(await asData).toEqual({ isCached: true, data: { a: 1 } });
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	/*
	 * A cap is a moment the entry must not outlive (a VAT rate dated ahead on the product page).
	 * It is asked on a miss only, so a hit pays nothing for it.
	 */
	describe('ttlCap', () => {
		const key = 'nready-api:product:1:en:public-read';

		it('shortens the TTL to the cap', async () => {
			const { provider, ttls } = buildProvider();
			const capAt = new Date(Date.now() + 10_000);

			await provider.getJson(
				key,
				async () => ({ a: 1 }),
				3600,
				async () => capAt,
			);

			expect(ttls.get(key)).toBeGreaterThanOrEqual(9);
			expect(ttls.get(key)).toBeLessThanOrEqual(10);
		});

		it('keeps the TTL when the cap lies beyond it, or there is none', async () => {
			const { provider, ttls } = buildProvider();

			await provider.getJson(
				key,
				async () => ({ a: 1 }),
				60,
				async () => new Date(Date.now() + 3_600_000),
			);
			expect(ttls.get(key)).toBe(60);

			await provider.getJson(
				'other',
				async () => ({ a: 1 }),
				60,
				async () => null,
			);
			expect(ttls.get('other')).toBe(60);
		});

		it('keeps one second for a cap already past', async () => {
			const { provider, ttls } = buildProvider();

			await provider.getJson(
				key,
				async () => ({ a: 1 }),
				3600,
				async () => new Date(Date.now() - 5_000),
			);

			expect(ttls.get(key)).toBe(1);
		});

		it('is not asked on a hit', async () => {
			const { provider, store } = buildProvider();
			const cap = jest.fn(async () => null);

			store.set(key, '{"a":1}');

			await provider.getJson(key, async () => ({ a: 2 }), 3600, cap);

			expect(cap).not.toHaveBeenCalled();
		});
	});

	it('answers null as JSON text and stores nothing', async () => {
		const { provider, store } = buildProvider();
		const key = provider.buildKey('product', 'missing');

		const result = await provider.getJson(key, async () => null, ttl);

		expect(result.json).toBe('null');
		expect(store.has(key)).toBe(false);
	});
});
