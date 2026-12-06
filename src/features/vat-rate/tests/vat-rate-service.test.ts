import { expect, jest } from '@jest/globals';
import dayjs from '@/config/dayjs.config';
import { Configuration } from '@/config/settings.config';
import type VatRateEntity from '@/features/vat-rate/vat-rate.entity';
import { registerVatRateChangedHandler } from '@/features/vat-rate/vat-rate.hooks';
import { getVatRateEntityMock } from '@/features/vat-rate/vat-rate.mock';
import type { VatRateQuery } from '@/features/vat-rate/vat-rate.repository';
import { toVatDay, VatRateService } from '@/features/vat-rate/vat-rate.service';
import { cacheProvider } from '@/providers/cache.provider';
import { createMockRepository } from '@/tests/jest-service.setup';
import { mockId } from '@/tests/mocks/uuid.mock';

describe('VatRateService', () => {
	beforeEach(() => {
		jest.restoreAllMocks();
	});

	const mockVatRate = createMockRepository<VatRateEntity, VatRateQuery>();
	const serviceVatRate = new VatRateService(mockVatRate.repository);

	/*
	 * The moment a cached gross price must not outlive: a row dated ahead takes over at the start
	 * of its day with no write to clean anything.
	 */
	describe('nextChangeAt', () => {
		it('answers the start of the earliest day dated after today, in the app timezone', async () => {
			mockVatRate.query.first.mockResolvedValue({
				valid_from: '2999-01-01',
			} as never);

			const result = await serviceVatRate.nextChangeAt('ro');

			expect(mockVatRate.query.filterBy).toHaveBeenCalledWith(
				'country_code',
				'RO',
			);
			expect(mockVatRate.query.filterBy).toHaveBeenCalledWith(
				'valid_from',
				toVatDay(new Date()),
				'>',
			);
			expect(result).toEqual(
				dayjs
					.tz('2999-01-01', Configuration.get('app.timezone'))
					.toDate(),
			);
		});

		it('answers null when nothing is scheduled', async () => {
			mockVatRate.query.first.mockResolvedValue(null);

			expect(await serviceVatRate.nextChangeAt('RO')).toBeNull();
		});

		// Its day has arrived since it was cached - no write announced that
		it('reads again past a cached answer that is no longer ahead', async () => {
			jest.spyOn(cacheProvider, 'get').mockResolvedValue({
				isCached: true,
				data: { valid_from: '2000-01-01' },
			});
			mockVatRate.query.first.mockResolvedValue({
				valid_from: '2999-01-01',
			} as never);

			const result = await serviceVatRate.nextChangeAt('RO');

			expect(mockVatRate.query.first).toHaveBeenCalledTimes(1);
			expect(result).toEqual(
				dayjs
					.tz('2999-01-01', Configuration.get('app.timezone'))
					.toDate(),
			);
		});
	});

	/*
	 * A gross price is baked into every cached product page, so each write is announced after it
	 * lands, whatever its date.
	 */
	describe('announces the change', () => {
		afterEach(() => {
			registerVatRateChangedHandler(null);
		});

		it.each([
			[
				'update',
				() => {
					mockVatRate.repository.save.mockResolvedValue(
						getVatRateEntityMock(),
					);

					return serviceVatRate.update({ id: mockId(1), rate: 21 });
				},
			],
			[
				'delete',
				() => {
					mockVatRate.query.delete.mockResolvedValue(1);

					return serviceVatRate.delete(mockId(1));
				},
			],
		])('on %s', async (_name, write) => {
			const onChanged = jest.fn(async () => {});
			registerVatRateChangedHandler(onChanged);

			await write();

			expect(onChanged).toHaveBeenCalledTimes(1);
		});
	});
});
