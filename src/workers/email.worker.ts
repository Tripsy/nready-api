import { type Job, Worker } from 'bullmq';
import { Configuration } from '@/config/settings.config';
import { MailQueueStatusEnum } from '@/features/mail-queue/mail-queue.entity';
import { getMailQueueRepository } from '@/features/mail-queue/mail-queue.repository';
import { createCurrentDate } from '@/helpers/date.helper';
import { getErrorMessage } from '@/helpers/system.helper';
import { type EmailQueueData, sendEmail } from '@/providers/email.provider';
import { getSystemLogger } from '@/providers/logger.provider';
import { getQueuePrefix } from '@/queues/queue.prefix';

/*
 * The worker runs inside the API process and owns no lifecycle of its own: it registers no
 * signal handlers and never calls `process.exit`. Shutdown belongs to `server.ts`, which closes
 * it through `closeEmailWorker()` before the database and Redis connections a job in progress
 * still writes through. Importing this module has no side effect - nothing connects until
 * `startEmailWorker()` runs.
 */
let emailWorker: Worker<EmailQueueData> | null = null;

/**
 * Delivery is at least once, made effectively once by the claim: the job moves its row from
 * `pending` to `sending` in one conditional UPDATE and sends only if that UPDATE took the row. A
 * second job for the same row - a requeue racing the original push, a stalled job BullMQ runs
 * again - finds it no longer `pending` and completes without sending.
 *
 * A failed send puts the row back to `pending` and rethrows, so BullMQ's `attempts` / `backoff`
 * retry it; the last attempt writes `error` instead, which nothing picks up again. `sent_at` is
 * stamped on success only.
 *
 * A send that succeeds but whose `sent` write fails leaves the row `sending`. The requeue sweeper
 * resets a stale `sending` row to `pending`, so that mail goes out a second time - the one
 * duplicate this design accepts, since whether the provider delivered it is unknowable here.
 */
export async function processEmailJob(job: Job<EmailQueueData>): Promise<void> {
	const { mailQueueId, emailContent, to, from } = job.data;
	const repository = getMailQueueRepository();

	const claim = await repository.update(
		{ id: mailQueueId, status: MailQueueStatusEnum.PENDING },
		{ status: MailQueueStatusEnum.SENDING },
	);

	if (!claim.affected) {
		getSystemLogger().info(
			`Email job ${job.id} skipped: mail queue ${mailQueueId} is not pending`,
		);

		return;
	}

	try {
		await sendEmail({
			content: emailContent,
			to: to,
			from: from,
		});
	} catch (error: unknown) {
		const errorMessage = getErrorMessage(error);

		// `attemptsMade` counts the failures before this one
		const isLastAttempt = job.attemptsMade + 1 >= (job.opts.attempts ?? 1);

		await repository.update(mailQueueId, {
			status: isLastAttempt
				? MailQueueStatusEnum.ERROR
				: MailQueueStatusEnum.PENDING,
			error: errorMessage,
		});

		getSystemLogger().error(
			`Email job ${job.id} failed (attempt ${job.attemptsMade + 1}): ${errorMessage}`,
		);

		throw error;
	}

	await repository.update(mailQueueId, {
		status: MailQueueStatusEnum.SENT,
		error: null,
		sent_at: createCurrentDate(),
	});

	getSystemLogger().info(
		`Email job ${job.id} sent mail queue ${mailQueueId}`,
	);
}

export function startEmailWorker(): Worker<EmailQueueData> {
	if (emailWorker) {
		return emailWorker;
	}

	emailWorker = new Worker<EmailQueueData>('emailQueue', processEmailJob, {
		/*
		 * A dedicated connection, not the shared `getRedisClient()` singleton: a BullMQ
		 * worker issues blocking reads (BRPOPLPUSH), which occupy the connection for the
		 * length of the block and would stall every other command sharing it.
		 *
		 * The password is not optional. Without it this silently works anywhere Redis is
		 * unauthenticated - every development machine - and fails in production with
		 * "NOAUTH Authentication required", surfacing as emails that never arrive while the
		 * API keeps reporting success.
		 */
		connection: {
			host: Configuration.get('redis.host'),
			port: Configuration.get('redis.port'),
			password: Configuration.get('redis.password'),
		},
		// Same prefix as the queue it consumes - see `queue.prefix.ts`
		prefix: getQueuePrefix(),
		concurrency: 5,
		/*
		 * BullMQ's defaults, spelled out because the claim depends on them: a job whose lock
		 * lapses (a send stuck past 30s, a killed process) is run once more, finds its row
		 * already `sending` and completes without sending. The row is then recovered by the
		 * requeue sweeper, not by BullMQ.
		 */
		lockDuration: 30000,
		maxStalledCount: 1,
	});

	// Worker-level errors (Redis connection issues, etc.)
	emailWorker.on('error', (err: Error) => {
		getSystemLogger().error(
			{
				err: {
					message: err.message,
					stack: err.stack,
					name: err.name,
				},
			},
			'Email worker error',
		);
	});

	emailWorker.on('ready', () => {
		getSystemLogger().debug('Email worker is ready and listening for jobs');
	});

	return emailWorker;
}

/**
 * Stops taking jobs and waits for the ones in progress to finish, so a send is not cut off
 * halfway and retried by BullMQ as stalled - which would deliver the email twice. A no-op
 * when the worker was never started (`worker.enabled` off).
 */
export async function closeEmailWorker(): Promise<void> {
	if (!emailWorker) {
		return;
	}

	const worker = emailWorker;

	emailWorker = null;

	await worker.close();
}
