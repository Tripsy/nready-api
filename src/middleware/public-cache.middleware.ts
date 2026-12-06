import type { NextFunction, Request, Response } from 'express';
import { Configuration } from '@/config/settings.config';

/**
 * Lets a shared cache (CDN, reverse proxy) hold an anonymous catalog response.
 *
 * Opt-in per route, through `handlers` - never by path prefix: `/public/*` also carries the
 * cart, orders and invoices, which belong to one caller. Attach it only to a handler whose body
 * does not depend on `res.locals.auth`.
 *
 * - `s-maxage` is the shared cache's lifetime (`cache.httpTtl`), and twice that is
 *   served stale while it revalidates. `max-age=0` keeps browsers asking every time - a cheap
 *   304 against Express's ETag - so a browser never holds a copy longer than the proxy.
 * - `Vary: Accept-Language` because `languageMiddleware` falls back to that header when no
 *   `?lang=` is given. `Vary: X-Api-Key` keys the shared copy by client key, so a cache never
 *   answers a caller `clientKeyMiddleware` would have refused.
 * - Worst-case staleness is the server-side cache (`cache.publicTtl`) plus `s-maxage` plus the
 *   stale window - the product listing can show a product that late after its sellable window.
 *
 * An error thrown after this ran is answered with `no-store` by `errorHandler`, so a 404 or
 * 5xx behind a cached route is never stored.
 *
 * Not named `*RateLimiter`: that suffix would replace the route's default rate limiter.
 */
export function publicCacheControl(
	req: Request,
	res: Response,
	next: NextFunction,
): void {
	applyPublicCacheControl(req, res);

	next();
}

/**
 * The same headers, set from inside a handler - for a route whose answer is shareable only
 * some of the time, which a route-level handler cannot know before the handler runs. The
 * article page is the case: a public article reads the same for everyone, a restricted one is
 * gated on the caller and must not reach a shared cache.
 */
export function applyPublicCacheControl(req: Request, res: Response): void {
	const ttl = Configuration.get('cache.httpTtl');

	if (ttl > 0 && (req.method === 'GET' || req.method === 'HEAD')) {
		res.set(
			'Cache-Control',
			`public, max-age=0, s-maxage=${ttl}, stale-while-revalidate=${ttl * 2}`,
		);
		res.vary('Accept-Language');
		res.vary('X-Api-Key');
	}
}
