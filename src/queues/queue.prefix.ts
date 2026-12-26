import { Configuration } from '@/config/settings.config';

/**
 * The BullMQ key prefix, which every `Queue` and `Worker` of this app must share - a worker only
 * sees jobs pushed under its own prefix.
 *
 * Derived from `redis.keyPrefix` because several apps share one Redis instance and database and
 * use the same queue names (`emailQueue`). Under BullMQ's default `bull` prefix they all consume
 * one queue, and a worker of another app takes the job, finds no such `mail_queue` row in its own
 * database and completes it as skipped - the mail stays `pending` here and is never sent.
 */
export function getQueuePrefix(): string {
	return `${Configuration.get('redis.keyPrefix')}:bull`;
}
