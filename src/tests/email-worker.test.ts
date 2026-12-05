import { expect, jest } from '@jest/globals';
import type { Job } from 'bullmq';
import { MailQueueStatusEnum } from '@/features/mail-queue/mail-queue.entity';
import type { EmailQueueData } from '@/providers/email.provider';
import { mockId } from '@/tests/mocks/uuid.mock';

/*
 * The repository and the provider are replaced before the worker is imported: `dataSource` is
 * never initialized under `test`, and nothing here may reach a mail transport.
 */
const update =
	jest.fn<(...args: unknown[]) => Promise<{ affected?: number }>>();
const sendEmail = jest.fn<(...args: unknown[]) => Promise<void>>();

jest.unstable_mockModule('@/features/mail-queue/mail-queue.repository', () => ({
	getMailQueueRepository: () => ({ update }),
}));

jest.unstable_mockModule('@/providers/email.provider', () => ({
	sendEmail,
}));

const { processEmailJob } = await import('@/workers/email.worker');

const MAIL_QUEUE_ID = mockId(1);

function buildJob(attemptsMade: number, attempts: number = 3) {
	return {
		id: MAIL_QUEUE_ID,
		attemptsMade: attemptsMade,
		opts: { attempts: attempts },
		data: {
			mailQueueId: MAIL_QUEUE_ID,
			emailContent: { subject: 'Subject', html: '<p>Body</p>' },
			to: { name: 'To', address: 'to@sample.com' },
		},
	} as unknown as Job<EmailQueueData>;
}

describe('email worker - processEmailJob', () => {
	beforeEach(() => {
		jest.clearAllMocks();
	});

	it('should claim the row only from pending', async () => {
		update.mockResolvedValue({ affected: 1 });
		sendEmail.mockResolvedValue();

		await processEmailJob(buildJob(0));

		expect(update).toHaveBeenNthCalledWith(
			1,
			{ id: MAIL_QUEUE_ID, status: MailQueueStatusEnum.PENDING },
			{ status: MailQueueStatusEnum.SENDING },
		);
	});

	it('should not send when another job holds the row', async () => {
		update.mockResolvedValueOnce({ affected: 0 });

		await expect(processEmailJob(buildJob(0))).resolves.toBeUndefined();

		expect(sendEmail).not.toHaveBeenCalled();
		expect(update).toHaveBeenCalledTimes(1);
	});

	it('should mark the row sent with sent_at on success', async () => {
		update.mockResolvedValue({ affected: 1 });
		sendEmail.mockResolvedValue();

		await processEmailJob(buildJob(0));

		expect(sendEmail).toHaveBeenCalledTimes(1);
		expect(update).toHaveBeenLastCalledWith(
			MAIL_QUEUE_ID,
			expect.objectContaining({
				status: MailQueueStatusEnum.SENT,
				error: null,
				sent_at: expect.any(Date),
			}),
		);
	});

	it('should put the row back to pending and rethrow while attempts remain', async () => {
		update.mockResolvedValue({ affected: 1 });
		sendEmail.mockRejectedValue(new Error('SMTP down'));

		await expect(processEmailJob(buildJob(0))).rejects.toThrow('SMTP down');

		expect(update).toHaveBeenLastCalledWith(MAIL_QUEUE_ID, {
			status: MailQueueStatusEnum.PENDING,
			error: 'SMTP down',
		});
	});

	it('should mark the row error on the last attempt and rethrow', async () => {
		update.mockResolvedValue({ affected: 1 });
		sendEmail.mockRejectedValue(new Error('SMTP down'));

		await expect(processEmailJob(buildJob(2))).rejects.toThrow('SMTP down');

		expect(update).toHaveBeenLastCalledWith(MAIL_QUEUE_ID, {
			status: MailQueueStatusEnum.ERROR,
			error: 'SMTP down',
		});
	});
});
