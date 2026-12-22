import { expect, jest } from '@jest/globals';
import type AccountTokenEntity from '@/features/account/account-token.entity';
import type { AccountTokenQuery } from '@/features/account/account-token.repository';
import { AccountTokenService } from '@/features/account/account-token.service';
import type UserEntity from '@/features/user/user.entity';
import { type UserStatus, UserStatusEnum } from '@/features/user/user.entity';
import {
	registerUserChangedHandler,
	type UserChangedPayload,
} from '@/features/user/user.hooks';
import {
	getUserEntityMock,
	userOutputPayloads,
} from '@/features/user/user.mock';
import type { UserQuery } from '@/features/user/user.repository';
import { UserService } from '@/features/user/user.service';
import type { UserValidator } from '@/features/user/user.validator';
import type { ValidatorOutput } from '@/shared/types/mock.type';
import {
	createMockRepository,
	testServiceDelete,
	testServiceFindByFilter,
	testServiceFindById,
	testServiceRestore,
	testServiceUpdate,
	testServiceUpdateStatus,
} from '@/tests/jest-service.setup';
import { mockId } from '@/tests/mocks/uuid.mock';

describe('UserService', () => {
	beforeEach(() => {
		jest.restoreAllMocks();
	});

	const mockUser = createMockRepository<UserEntity, UserQuery>();
	const mockAccountToken = createMockRepository<
		AccountTokenEntity,
		AccountTokenQuery
	>();

	const serviceAccountToken = new AccountTokenService(
		mockAccountToken.repository,
	);
	const serviceUser = new UserService(
		mockUser.repository,
		serviceAccountToken,
	);

	it('should create entry', async () => {
		const entity = getUserEntityMock();
		const createData = userOutputPayloads.create;

		jest.spyOn(serviceUser, 'findByEmail').mockResolvedValue(null);
		mockUser.repository.save.mockResolvedValue(entity);

		const result = await serviceUser.create(createData);

		expect(mockUser.repository.save).toHaveBeenCalled();
		expect(result).toBe(entity);
	});

	testServiceUpdate<UserEntity>(
		serviceUser,
		mockUser.repository,
		getUserEntityMock(),
	);

	testServiceUpdateStatus<UserEntity, UserStatus>(
		serviceUser,
		mockUser.repository,
		{
			good: { from: UserStatusEnum.INACTIVE, to: UserStatusEnum.ACTIVE },
			bad: undefined,
		},
	);

	testServiceDelete<UserEntity, UserQuery>(mockUser.query, serviceUser);

	testServiceRestore<UserEntity, UserQuery>(mockUser.query, serviceUser);

	/*
	 * An article page and a comment thread name the account, so a write that changes the name or
	 * email - or takes the account in or out of the join - is announced after it lands.
	 */
	describe('announces the user', () => {
		const listen = () => {
			const onChanged = jest.fn(
				async (_payload: UserChangedPayload) => {},
			);

			registerUserChangedHandler('test', onChanged);

			return onChanged;
		};

		afterEach(() => {
			registerUserChangedHandler('test', null);
		});

		it.each([
			['name', { name: 'Renamed' }],
			['email', { email: 'renamed@example.com' }],
		])('on an update carrying %s', async (_column, change) => {
			mockUser.repository.save.mockResolvedValue({
				id: mockId(1),
			} as never);
			const onChanged = listen();

			await serviceUser.update({ id: mockId(1), ...change });

			expect(onChanged).toHaveBeenCalledWith({ ids: [mockId(1)] });
		});

		it('not on an update without either', async () => {
			mockUser.repository.save.mockResolvedValue({
				id: mockId(1),
			} as never);
			const onChanged = listen();

			await serviceUser.update({
				id: mockId(1),
				status: UserStatusEnum.ACTIVE,
			});

			expect(onChanged).not.toHaveBeenCalled();
		});

		it.each([
			['delete', () => serviceUser.delete(mockId(1))],
			['restore', () => serviceUser.restore(mockId(1))],
		])('on %s', async (_name, write) => {
			mockUser.query.delete.mockResolvedValue(1);
			mockUser.query.restore.mockReturnThis();
			const onChanged = listen();

			await write();

			expect(onChanged).toHaveBeenCalledWith({ ids: [mockId(1)] });
		});
	});

	testServiceFindById<UserEntity, UserQuery>(mockUser.query, serviceUser);

	it('should find entity by email', async () => {
		const entity = getUserEntityMock();

		mockUser.query.first.mockResolvedValue(entity);

		const result = await serviceUser.findByEmail(entity.email);

		expect(mockUser.query.filterByEmail).toHaveBeenCalledWith(entity.email);
		expect(mockUser.query.first).toHaveBeenCalled();
		expect(result).toBe(entity);
	});

	testServiceFindByFilter<UserEntity, UserQuery, UserValidator>(
		mockUser.query,
		serviceUser,
		userOutputPayloads.find,
	);

	describe('updateData - password deadline', () => {
		const deadline = new Date('2027-01-15T10:00:00.000Z');

		async function saved(
			data: Partial<ValidatorOutput<UserValidator, 'update'>>,
		): Promise<Partial<UserEntity>> {
			jest.spyOn(serviceUser, 'findByEmail').mockResolvedValue(null);
			jest.spyOn(
				serviceAccountToken,
				'removeAccountTokenForUser',
			).mockResolvedValue();
			mockUser.repository.save.mockResolvedValue(getUserEntityMock());

			const entry = {
				...getUserEntityMock(),
				password_expire_at: deadline,
			};

			await serviceUser.updateData(entry, {
				id: entry.id,
				email: entry.email,
				...data,
			} as ValidatorOutput<UserValidator, 'update'>);

			return mockUser.repository.save.mock
				.calls[0][0] as Partial<UserEntity>;
		}

		it('clears the deadline when a password is sent without one', async () => {
			const entry = await saved({ password: 'Secure@123' });

			expect(entry.password_expire_at).toBeNull();
		});

		it('keeps the deadline a password is sent with', async () => {
			const next = new Date('2027-02-01T08:00:00.000Z');
			const entry = await saved({
				password: 'Secure@123',
				password_expire_at: next,
			});

			expect(entry.password_expire_at).toBe(next);
		});

		it('clears the deadline on an explicit null', async () => {
			const entry = await saved({ password_expire_at: null });

			expect(entry.password_expire_at).toBeNull();
		});

		it('leaves the deadline alone when neither is sent', async () => {
			const entry = await saved({ name: 'Renamed' });

			expect(entry.password_expire_at).toBe(deadline);
		});
	});
});
