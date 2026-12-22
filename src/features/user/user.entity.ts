import { Column, Entity, Index } from 'typeorm';
import { EntityAbstract } from '@/shared/abstracts/entity.abstract';
import type { StatusTransitions } from '@/shared/types/common.type';
import { type UserRole, UserRoleEnum } from '@/shared/types/user-role.type';

export const UserStatusEnum = {
	ACTIVE: 'active',
	INACTIVE: 'inactive',
	PENDING: 'pending',
} as const;

export type UserStatus = (typeof UserStatusEnum)[keyof typeof UserStatusEnum];

// Allowed status transition configuration
export const STATUS_TRANSITIONS: StatusTransitions<UserStatus> = {
	[UserStatusEnum.ACTIVE]: [UserStatusEnum.INACTIVE],
	[UserStatusEnum.INACTIVE]: [UserStatusEnum.ACTIVE],
	[UserStatusEnum.PENDING]: [UserStatusEnum.ACTIVE, UserStatusEnum.INACTIVE],
};

export const UserOperatorTypeEnum = {
	SELLER: 'seller',
	PRODUCT_MANAGER: 'product_manager',
	CONTENT_EDITOR: 'content_editor',
} as const;

export type UserOperatorType =
	(typeof UserOperatorTypeEnum)[keyof typeof UserOperatorTypeEnum];

const ENTITY_TABLE_NAME = 'user';

@Entity({
	name: ENTITY_TABLE_NAME,
	schema: 'public',
})
export default class UserEntity extends EntityAbstract {
	static readonly NAME: string = ENTITY_TABLE_NAME;
	static readonly HAS_CACHE: boolean = true;

	@Column('varchar', { nullable: false })
	name!: string;

	@Column('varchar', { nullable: false })
	@Index('IDX_user_email', { unique: true, where: 'deleted_at IS NULL' })
	email!: string;

	@Column({ type: 'timestamp', nullable: true })
	email_verified_at!: Date | null;

	/*
	 * Nullable because an account created through social sign-in has no password at all -
	 * see `account-oauth.service.ts`. `null` is the honest representation: an unusable
	 * placeholder hash would be indistinguishable from a real one, and password recovery
	 * would happily hand such an account a working password.
	 */
	@Column('varchar', { nullable: true, select: false })
	password!: string | null;

	@Column({ type: 'timestamp', nullable: false })
	password_updated_at!: Date;

	/*
	 * The date by which the account must set or change its password; null when nothing is
	 * required of it. A password past this date no longer signs in (`login` answers
	 * `password_expired`, and "Forgot password" is the way back), while open sessions keep
	 * working, and the UI shows a notice above its header from 3 days before. Set by an
	 * administrator on the user create / update form - with a temporary password, say - and
	 * cleared by every password write (`AccountService.updatePassword`, and
	 * `UserService.updateData` unless the same update sets a new date).
	 *
	 * On a passwordless account it is the deadline to set a first one. A social sign-in account
	 * has no password either, but is never given a deadline, so it is never nagged.
	 */
	@Column({ type: 'timestamp', nullable: true })
	password_expire_at!: Date | null;

	@Column('varchar', { length: 3, nullable: false })
	language!: string;

	@Column({
		type: 'enum',
		enum: UserStatusEnum,
		default: UserStatusEnum.PENDING,
		nullable: false,
	})
	status!: UserStatus;

	@Column({
		type: 'enum',
		enum: UserRoleEnum,
		default: UserRoleEnum.MEMBER,
		nullable: false,
	})
	role!: UserRole;

	@Column({
		type: 'enum',
		enum: UserOperatorTypeEnum,
		nullable: true,
		comment: 'Operator type; only relevant when role is OPERATOR',
	})
	operator_type!: UserOperatorType | null;
}
