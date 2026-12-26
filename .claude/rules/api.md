---
paths:
  - "src/app.ts"
  - "src/config/routes.setup.ts"
  - "src/config/rate-limit.config.ts"
  - "src/features/**/*.routes.ts"
  - "src/features/**/*.controller.ts"
  - "src/middleware/output-handler.middleware.ts"
  - "src/middleware/validate-params.middleware.ts"
  - "src/shared/abstracts/controller.abstract.ts"
---

# API Protocol

**Scope:** Express app setup, route registration, controller structure, response format.

## 1. Core Philosophy

- **One response envelope, everywhere.** Every JSON response - success or error - goes through `res.locals.output` (an `OutputWrapper`, set by `outputHandler` middleware). Never `res.json({...})` with a hand-built object.
- **Thin controllers.** A controller action does exactly four things in order: authorize (`this.policy.canX(...)`), validate (`this.validate(...)`), delegate to the service, write the output. Business logic belongs in `*.service.ts`, not the controller.
- **No API version prefix.** Routes are plain (`/products`, `/account/login`, ...) - do not invent `/api/v1/...` prefixes; none exist in this codebase.

## 2. Response Envelope

`res.locals.output` is an `OutputWrapper` (`src/middleware/output-handler.middleware.ts`) - read its methods there. Two behaviors are not obvious from the signatures: `raw()`/`toJSON()` are called implicitly by `res.json(res.locals.output)`, and they auto-set `success: true` for 2xx status codes and strip empty `errors`/`data`/`meta`.

**A cached payload can go in as text.** `CacheProvider.getJson()` answers the stored JSON text; `res.locals.output.json(text)` sets it as `data`, and `res.type('json').send(res.locals.output.serialize())` splices it into the envelope without parsing it - the one sanctioned alternative to `res.json(res.locals.output)`, for hot cached reads (`ProductPublicController`). Same envelope either way; `res.json` still works but parses the text back.

**Messages are English-only; the key travels with them.** `lang()` resolves against `en.json` and nothing else - `message` is finished English text. Each resolution is recorded in the request context, and `OutputWrapper.message()` looks the text up there to add `message_key` (plus `message_vars` for its `{{slots}}`) - so a client can show its own translation and fall back to the English. This works only for text that came straight from `lang()`: never build a response message by concatenating strings, post-editing `lang()` output, or reading `res.locals.language`, or the key is lost.

`nready-ui` does not read `message_key` and has no `api.*` namespace. A success toast shows the UI's own `<entity>.action.<action>.success` text, and an error shows the API's English `message` as it arrives. So a new `success` key needs nothing in the UI beyond the action's own locale entry. A new `error` key needs nothing either, but its English is what a UI user reads: write it as a sentence an operator can act on.

**The echoed `request` block is debug-only.** `raw()` drops `request` entirely unless `app.debug` is on, because `request.headers` carries the `Authorization` bearer token and the cookie jar. Never re-add an unconditional echo of request data, and don't rely on `request` being present in a response.

## 3. Status Codes

- `create` actions: `res.status(201).json(res.locals.output)`.
- Everything else: plain `res.json(res.locals.output)` (defaults to 200).
- Non-2xx outcomes are expressed by **throwing** a `CustomError` subclass (see `error-handling.md`), not by manually calling `res.status(4xx)` - the one exception is deliberate soft-failures like the "too many active sessions" case in `account.controller.ts`, which sets `res.status(403)` directly because it still returns a normal (non-error) payload.

## 4. Controller Structure

See `src/features/brand/brand.controller.ts` for the canonical shape.

- Extend `BaseController`, inject dependencies (policy, validator, service, and anything else the feature needs - cache provider, other services) via the constructor.
- Every action is a class-field arrow function wrapped in `asyncHandler(...)` (`src/helpers/async.handler.ts`) - this forwards rejected promises to Express's error pipeline. An action not wrapped in `asyncHandler` will crash the process instead of returning an error response.
- Export a singleton instance at the bottom of the file (`export const productController = new ProductController(...)`), constructed with the feature's real policy/validator/service singletons.

## 5. Route Files

Every feature with HTTP endpoints has a `<feature>.routes.ts` that default-exports an **async factory** (routes are auto-discovered by scanning `**/*.routes.ts` under `src/features/`, see `src/config/routes.setup.ts`). `src/features/brand/brand.routes.ts` is the canonical shape.

- Lazy-import the controller inside the factory (`await import(...)`) - don't import it at module top-level, this keeps route registration decoupled from full controller instantiation order.
- `basePath` + each route's `path` form the full URL; `method` is one of `get`/`post`/`put`/`delete`/`patch`.
- `handlers` is an array of extra middleware run **before** the controller action - mainly the param pre-checks from `validate-params.middleware.ts` (`validateParamsWhenId`, `validateParamsWhenEnum`; see `validation.md` §6) and/or a specific rate limiter.
- `publicCacheControl` (`src/middleware/public-cache.middleware.ts`) in `handlers` lets a CDN or reverse proxy hold the response (`s-maxage` = `cache.httpTtl`, `Vary: Accept-Language, X-Api-Key`). Opt-in per route, never by prefix - `/public/*` also carries the cart, orders and invoices - and only on a handler whose body does not read `res.locals.auth`. A route shareable only some of the time calls `applyPublicCacheControl(req, res)` from the handler once it knows - the article page does, for a `public` article. `errorHandler` answers every error `no-store`, so a failure behind it is never stored.
- A rate limiter is auto-attached to every route: if none of `handlers` is a function whose name ends in `RateLimiter`, `buildRoutes()` appends the default `apiRateLimiter`. For sensitive auth flows, pass `authLoginRateLimiter` / `authDefaultRateLimiter` explicitly instead (see `auth.md`).

## 6. Global Middleware Order (`src/app.ts`)

Don't reorder this chain without a specific reason - later middleware depends on earlier ones (`outputHandler` before anything that reads `res.locals.output`; `authMiddleware` before any route needs `res.locals.auth`):

`helmet` → `corsHandler` → `clientKeyMiddleware` → `/health`, `/ready` → `compression` → body parsers (`cookie-parser`, `express.json({limit:'10mb'})`, `express.urlencoded`) → request-id → request-timeout → `outputHandler` → `languageMiddleware` → `authMiddleware` → `requestContextMiddleware` → feature routes → `notFoundHandler` → `errorHandler`.

`clientKeyMiddleware` sits directly behind CORS and ahead of the body parsers so an unkeyed caller is refused before a 10mb body is read; `/health` and `/ready` are exempt inside the middleware.

- `languageMiddleware` sets `res.locals.language`, which selects **content** language (brand/address/place/template entries, email rendering) - it has no effect on response messages, which are English-only (see §2).
- `authMiddleware` is skipped when `Configuration.isEnvironment('test')` - auth is never real in tests (see `testing.md`).
- `/health` and `/ready` are defined directly in `app.ts`, ahead of parsing and auth, which they don't need. `/health` is liveness only; `/ready` answers 503 unless the database and Redis are both up. Both answer raw JSON, outside the envelope.
- request-timeout (`request-timeout.middleware.ts`) is an idle timer on the response socket, not a total-duration one: a stalled handler gets a 503, a long-lived response that keeps writing is never cut. It formats the 503 by calling `errorHandler` directly, and `errorHandler` hands off to Express's default handler when headers are already sent - so a handler finishing after the 503 cannot write a second response.
