import { expect, jest } from '@jest/globals';
import cron from 'node-cron';
import type MailQueueEntity from '@/features/mail-queue/mail-queue.entity';
import { MailQueueStatusEnum } from '@/features/mail-queue/mail-queue.entity';
import type { MailQueueQuery } from '@/features/mail-queue/mail-queue.repository';
import { createMockQuery } from '@/tests/jest-service.setup';
import { mockId } from '@/tests/mocks/uuid.mock';

/*
 * Same shape as `log-data-cron-jobs.test.ts`: the repository is replaced before the job is
 * imported, since `dataSource` is never initialized under `test`.
 */
const query = createMockQuery() as unknown as jest.Mocked<MailQueueQuery>;
const update =
	jest.fn<(...args: unknown[]) => Promise<{ affected?: number }>>();
const buildEmailQueueData = jest.fn((row: { id: string }) => ({
	mailQueueId: row.id,
}));
const enqueueEmail = jest.fn<(...args: unknown[]) => Promise<void>>();

jest.unstable_mockModule('@/features/mail-queue/mail-queue.repository', () => ({
	getMailQueueRepository: () => ({
		createQuery: () => query,
		update,
	}),
}));

jest.unstable_mockModule('@/providers/email.provider', () => ({
	buildEmailQueueData,
	enqueueEmail,
}));

const job = await import(
	'@/features/mail-queue/cron-jobs/clean-mail-queue.cron'
);

const requeueJob = await import(
	'@/features/mail-queue/cron-jobs/requeue-mail-queue.cron'
);

const DAY_IN_SECONDS = 86400;

/** Only `id` is read past the mocked `buildEmailQueueData`. */
function pendingRows(): MailQueueEntity[] {
	return [{ id: mockId(1) }, { id: mockId(2) }] as MailQueueEntity[];
}

describe('mail-queue cron jobs', () => {
	beforeEach(() => {
		jest.clearAllMocks();
	});

	describe('clean-mail-queue module contract', () => {
		it('should default-export a function', () => {
			expect(typeof job.default).toBe('function');
		});

		it('should export a cron expression node-cron accepts', () => {
			expect(cron.validate(job.SCHEDULE_EXPRESSION)).toBe(true);
		});

		it('should export a numeric EXPECTED_RUN_TIME', () => {
			expect(job.EXPECTED_RUN_TIME).toBeGreaterThan(0);
		});
	});

	describe('clean-mail-queue', () => {
		it('should hard-delete rows created over 12 months ago', async () => {
			query.delete.mockResolvedValue(42);

			const result = await job.default();

			const [column, from, to] = query.filterByRange.mock.calls[0];

			expect(column).toBe('created_at');
			expect(from).toBeUndefined();

			// Asserted as a window so the test does not race the clock
			const expected = Date.now() - DAY_IN_SECONDS * 365 * 1000;

			expect((to as Date).getTime()).toBeGreaterThan(expected - 5000);
			expect((to as Date).getTime()).toBeLessThan(expected + 5000);

			// No `deleted_at` on the table: a soft delete would silently no-op
			expect(query.delete).toHaveBeenCalledWith(false, true, true);

			expect(result).toEqual({ removed: 42 });
		});
	});

	describe('requeue-mail-queue module contract', () => {
		it('should export a cron expression node-cron accepts', () => {
			expect(cron.validate(requeueJob.SCHEDULE_EXPRESSION)).toBe(true);
		});

		it('should export a numeric EXPECTED_RUN_TIME', () => {
			expect(requeueJob.EXPECTED_RUN_TIME).toBeGreaterThan(0);
		});
	});

	describe('requeue-mail-queue', () => {
		it('should reset stale sending rows and push stale pending ones', async () => {
			update.mockResolvedValueOnce({ affected: 2 });
			query.all.mockResolvedValue(pendingRows());
			enqueueEmail.mockResolvedValue();

			const result = await requeueJob.default();

			const [criteria, values] = update.mock.calls[0] as [
				Record<string, unknown>,
				Record<string, unknown>,
			];

			expect(criteria.status).toBe(MailQueueStatusEnum.SENDING);
			expect(values).toEqual({ status: MailQueueStatusEnum.PENDING });

			expect(query.filterBy).toHaveBeenCalledWith(
				'status',
				MailQueueStatusEnum.PENDING,
			);
			expect(enqueueEmail).toHaveBeenCalledTimes(2);
			expect(enqueueEmail).toHaveBeenCalledWith({
				mailQueueId: mockId(1),
			});

			expect(result).toEqual({ reset: 2, requeued: 2, failed: 0 });
		});

		it('should mark a row that no longer renders as error and go on', async () => {
			update.mockResolvedValue({ affected: 0 });
			query.all.mockResolvedValue(pendingRows());
			buildEmailQueueData.mockImplementationOnce(() => {
				throw new Error('Template render error');
			});
			enqueueEmail.mockResolvedValue();

			const result = await requeueJob.default();

			expect(update).toHaveBeenCalledWith(mockId(1), {
				status: MailQueueStatusEnum.ERROR,
				error: 'Template render error',
			});
			expect(enqueueEmail).toHaveBeenCalledTimes(1);
			expect(enqueueEmail).toHaveBeenCalledWith({
				mailQueueId: mockId(2),
			});

			expect(result).toEqual({ reset: 0, requeued: 1, failed: 1 });
		});
	});
});
