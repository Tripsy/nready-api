import { LessThan } from 'typeorm';
import { MailQueueStatusEnum } from '@/features/mail-queue/mail-queue.entity';
import { getMailQueueRepository } from '@/features/mail-queue/mail-queue.repository';
import { createPastDate } from '@/helpers/date.helper';
import { getErrorMessage } from '@/helpers/system.helper';
import { buildEmailQueueData, enqueueEmail } from '@/providers/email.provider';
import { getSystemLogger } from '@/providers/logger.provider';

/*
 * Every ten minutes, at :09, :19 ... :59 - minutes no other job starts on, since
 * `cron-time-check` reports jobs that share one.
 */
export const SCHEDULE_EXPRESSION = '9-59/10 * * * *';
export const EXPECTED_RUN_TIME = 5; // seconds

/**
 * A `pending` row untouched this long has no job behind it, or one still waiting in BullMQ - the
 * push carries the row id as its job id, so pushing it again is a no-op in the second case. Kept
 * above the retry backoff so a row between attempts is normally left alone.
 */
const PENDING_STALE_SECONDS = 120;

/**
 * A `sending` row this old was claimed by a worker that never wrote the outcome - killed mid-send,
 * or its `sent` write failed. Far above the worker's 30s lock, so a send still in progress is not
 * taken from it.
 */
const SENDING_STALE_SECONDS = 600;

/** Rows pushed per run; a larger backlog drains over the following runs. */
const BATCH_LIMIT = 200;

/*
 * The recovery half of the email queue: whatever `queueEmail` stored but never got to the worker -
 * the push failed (Redis down), or the job was lost - is pushed again from here. Safe to repeat
 * because the worker claims a row before sending it, so a push for a row already being handled or
 * sent costs a no-op job and nothing more.
 *
 * A stale `sending` row goes back to `pending` and out again on a later run. That is the one case
 * this resends a mail that may already have been delivered: the worker died between the provider
 * accepting it and the `sent` write, and nothing here can tell which.
 *
 * A row whose content no longer renders is marked `error` rather than retried forever. A push
 * that fails (Redis down) throws and fails the run - the rows stay `pending` for the next one.
 */
const requeueMailQueue = async () => {
	const repository = getMailQueueRepository();

	const resetResult = await repository.update(
		{
			status: MailQueueStatusEnum.SENDING,
			updated_at: LessThan(createPastDate(SENDING_STALE_SECONDS)),
		},
		{ status: MailQueueStatusEnum.PENDING },
	);

	const rows = await repository
		.createQuery()
		.select(['id', 'language', 'content', 'to', 'from'])
		.filterBy('status', MailQueueStatusEnum.PENDING)
		.filterByRange(
			'updated_at',
			undefined,
			createPastDate(PENDING_STALE_SECONDS),
		)
		.orderBy('id')
		.pagination(1, BATCH_LIMIT)
		.all();

	let requeued = 0;
	let failed = 0;

	for (const row of rows) {
		let emailQueueData: ReturnType<typeof buildEmailQueueData>;

		try {
			emailQueueData = buildEmailQueueData(row);
		} catch (error: unknown) {
			await repository.update(row.id, {
				status: MailQueueStatusEnum.ERROR,
				error: getErrorMessage(error),
			});

			getSystemLogger().error(
				error,
				`Mail queue ${row.id} no longer renders, marked as error`,
			);

			failed++;

			continue;
		}

		await enqueueEmail(emailQueueData);

		requeued++;
	}

	return {
		reset: resetResult.affected ?? 0,
		requeued: requeued,
		failed: failed,
	};
};

export default requeueMailQueue;
