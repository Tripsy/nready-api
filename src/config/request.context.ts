import { AsyncLocalStorage } from 'node:async_hooks';
import type { EntityId } from '@/shared/types/entity-id.type';

export const RequestContextSourceEnum = {
	CRON: 'cron',
	API: 'api',
	SEED: 'seed',
	UNKNOWN: 'unknown',
} as const;

export type RequestContextSource =
	(typeof RequestContextSourceEnum)[keyof typeof RequestContextSourceEnum];

export type RequestContext = {
	// Null when no user acts: a visitor, a cron run, a seed
	auth_id: EntityId | null;
	performed_by: string;
	request_id: string;
	source: RequestContextSource;
	language: string;
	/**
	 * Every message `lang()` resolved during this request, keyed by its English text. Only an
	 * HTTP request carries one (cron / seed contexts have no response to shape); see
	 * `messageSource()` in `message.setup.ts`.
	 */
	messages?: Map<string, MessageSource>;
};

/** The key (and `{{var}}` values) a resolved English message was built from. */
export type MessageSource = {
	key: string;
	vars?: Record<string, string>;
};

export const requestContext = new AsyncLocalStorage<RequestContext>();
