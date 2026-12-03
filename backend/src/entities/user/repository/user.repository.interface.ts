import { CreateUserDs } from '../application/data-structures/create-user.ds.js';
import { RegisterUserDs } from '../application/data-structures/register-user-ds.js';
import { ExternalRegistrationProviderEnum } from '../enums/external-registration-provider.enum.js';
import { UserEntity } from '../user.entity.js';

export interface IUserRepository {
	createUser(userData: CreateUserDs): Promise<UserEntity>;

	findOneUserById(userId: string): Promise<UserEntity | null>;

	findOneUserWithUserAction(userId: string): Promise<UserEntity>;

	findOneUserByEmail(
		email: string,
		externalRegistrationProvider?: ExternalRegistrationProviderEnum,
		samlNameId?: string,
	): Promise<UserEntity | null>;

	findUserWithConnections(userId: string): Promise<UserEntity>;

	findAllUsersInConnection(connectionId: string): Promise<Array<Omit<UserEntity, 'connections' | 'groups'>>>;

	saveRegisteringUser(
		userData: RegisterUserDs,
		externalRegistrationProvider?: ExternalRegistrationProviderEnum,
	): Promise<UserEntity>;

	saveUserEntity(user: UserEntity): Promise<UserEntity>;

	findOneUserWithEmailVerification(userId: string): Promise<UserEntity>;

	findUserByEmailEndCompanyIdWithEmailVerificationAndInvitation(email: string, companyId: string): Promise<UserEntity>;

	deleteUserEntity(user: UserEntity): Promise<UserEntity>;

	getUsersWithNotNullGCLIDsInTwoWeeks(): Promise<Array<UserEntity>>;

	getUserEmailOrReturnNull(userId: string): Promise<string | null>;

	getTrue(): Promise<boolean>;

	findUsersWithoutLogs(): Promise<Array<UserEntity>>;

	findOneUserByGitHubId(gitHubId: number): Promise<UserEntity>;

	findOneUserByEmailAndCompanyId(email: string, companyId: string | null): Promise<UserEntity | null>;

	findOneUserByIdAndCompanyId(userId: string, companyId: string): Promise<UserEntity>;

	findOneUserByIdWithCompany(userId: string): Promise<UserEntity>;

	findAllUsersWithEmail(email: string, externalProvider?: ExternalRegistrationProviderEnum): Promise<Array<UserEntity>>;

	/** Any account with this address: any company, any provider, confirmed or not (plan 53). */
	findAnyUserWithEmail(email: string): Promise<UserEntity | null>;

	/** Runs `fn` while no other self-service registration of `email` can run (plan 53). */
	withRegistrationEmailLock<T>(email: string, fn: () => Promise<T>): Promise<T>;

	findUsersByEmailsAndCompanyId(emails: Array<string>, companyId: string): Promise<Array<UserEntity>>;

	suspendUsers(userIds: Array<string>): Promise<Array<UserEntity>>;

	unSuspendUsers(userIds: Array<string>): Promise<Array<UserEntity>>;

	bulkSaveUpdatedUsers(updatedUsers: Array<UserEntity>): Promise<Array<UserEntity>>;

	findOneUserByEmailAndGroupId(email: string, groupId: string): Promise<UserEntity>;

	countUsersInCompany(companyId: string): Promise<number>;

	findUsersInCompany(companyId: string, orderByRole: boolean): Promise<Array<UserEntity>>;

	suspendNewestUsersInCompany(companyId: string, unsuspendedUsersLeft: number): Promise<Array<UserEntity>>;

	banUsersInCompany(companyId: string, bannedAt: Date): Promise<void>;

	unbanUsersInCompany(companyId: string): Promise<void>;
}
