import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import AbstractUseCase from '../../../common/abstract-use.case.js';
import { IGlobalDatabaseContext } from '../../../common/application/global-database-context.interface.js';
import { BaseType } from '../../../common/data-injection.tokens.js';
import { CompanyInfoEntity } from '../../../entities/company-info/company-info.entity.js';
import { UserRoleEnum } from '../../../entities/user/enums/user-role.enum.js';
import { UserEntity } from '../../../entities/user/user.entity.js';
import { generateGwtToken, IToken } from '../../../entities/user/utils/generate-gwt-token.js';
import { get2FaScope } from '../../../entities/user/utils/is-jwt-scope-need.util.js';
import { SignInMethodEnum } from '../../../entities/user-sign-in-audit/enums/sign-in-method.enum.js';
import { SignInStatusEnum } from '../../../entities/user-sign-in-audit/enums/sign-in-status.enum.js';
import { SignInAuditService } from '../../../entities/user-sign-in-audit/sign-in-audit.service.js';
import { Messages } from '../../../exceptions/text/messages.js';
import { Encryptor } from '../../../helpers/encryption/encryptor.js';
import { ValidationHelper } from '../../../helpers/validators/validation-helper.js';
import { TrustedHeaderLoginDs } from '../data-structures/trusted-header-login.ds.js';
import { ITrustedHeaderLoginUseCase } from './selfhosted-use-cases.interfaces.js';

/**
 * Signs in an existing user with the email that a trusted proxy put in a request header.
 *
 * When `autoCreateUsers` is true, the use case makes a user for an unknown email. Otherwise it refuses
 * the email. It refuses a suspended user and a user with two-factor authentication, because the proxy
 * does not ask for the second factor.
 * Refusals are 403, not 401, because the frontend goes to the login page after each 401.
 */
/**
 * The queue of user creations in this process. Two parallel sign-ins can both find no user.
 * Without the queue, both can make a user, and both can become the first administrator.
 */
let creationQueue: Promise<unknown> = Promise.resolve();

function runExclusive<T>(task: () => Promise<T>): Promise<T> {
	const result = creationQueue.then(task);
	creationQueue = result.catch(() => undefined);
	return result;
}

@Injectable()
export class TrustedHeaderLoginUseCase
	extends AbstractUseCase<TrustedHeaderLoginDs, IToken>
	implements ITrustedHeaderLoginUseCase
{
	constructor(
		@Inject(BaseType.GLOBAL_DB_CONTEXT)
		protected _dbContext: IGlobalDatabaseContext,
		private readonly signInAuditService: SignInAuditService,
	) {
		super();
	}

	protected async implementation(inputData: TrustedHeaderLoginDs): Promise<IToken> {
		const { ipAddress, userAgent, autoCreateUsers } = inputData;
		const email = inputData.email.trim().toLowerCase();

		if (!ValidationHelper.isValidEmail(email)) {
			await this.recordAudit(
				email,
				null,
				SignInStatusEnum.FAILED,
				ipAddress,
				userAgent,
				Messages.TRUSTED_HEADER_INVALID_EMAIL,
			);
			throw new ForbiddenException(Messages.TRUSTED_HEADER_INVALID_EMAIL);
		}

		const foundUsers = await this._dbContext.userRepository.findAllUsersWithEmail(email);
		if (foundUsers.length > 1) {
			await this.recordAudit(
				email,
				null,
				SignInStatusEnum.FAILED,
				ipAddress,
				userAgent,
				Messages.TRUSTED_HEADER_AMBIGUOUS_USER,
			);
			throw new ForbiddenException(Messages.TRUSTED_HEADER_AMBIGUOUS_USER);
		}

		let user = foundUsers[0];
		if (!user) {
			if (!autoCreateUsers) {
				await this.recordAudit(email, null, SignInStatusEnum.FAILED, ipAddress, userAgent, Messages.USER_NOT_FOUND);
				throw new ForbiddenException(Messages.TRUSTED_HEADER_USER_NOT_FOUND);
			}
			user = await runExclusive(() => this.findOrCreateUser(email, ipAddress, userAgent));
		}

		if (user.suspended) {
			await this.recordAudit(email, user.id, SignInStatusEnum.FAILED, ipAddress, userAgent, Messages.ACCOUNT_SUSPENDED);
			throw new ForbiddenException(Messages.ACCOUNT_SUSPENDED);
		}
		if (user.isOTPEnabled) {
			await this.recordAudit(
				email,
				user.id,
				SignInStatusEnum.FAILED,
				ipAddress,
				userAgent,
				Messages.TRUSTED_HEADER_OTP_ENABLED,
			);
			throw new ForbiddenException(Messages.TRUSTED_HEADER_OTP_ENABLED);
		}

		await this.recordAudit(email, user.id, SignInStatusEnum.SUCCESS, ipAddress, userAgent);
		const foundUserCompany = await this._dbContext.companyInfoRepository.findCompanyInfoByUserId(user.id);
		return generateGwtToken(user, get2FaScope(user, foundUserCompany), foundUserCompany?.id);
	}

	/**
	 * Makes a user for an email that the proxy signed in. A self-hosted instance has one company.
	 * The new user joins that company with the `USER` role and no groups.
	 * The user sees no connection until an administrator adds the user to a group. When the instance has no users, the new user
	 * becomes the administrator of a new company, the same as `/selfhosted/initial-user`.
	 * Call it only through `runExclusive`, so the user and company counts stay correct.
	 */
	private async findOrCreateUser(email: string, ipAddress?: string, userAgent?: string): Promise<UserEntity> {
		// A parallel request can make the user while this request waits in the queue.
		const [existingUser] = await this._dbContext.userRepository.findAllUsersWithEmail(email);
		if (existingUser) {
			return existingUser;
		}
		const companies = await this._dbContext.companyInfoRepository.find({ take: 2 });
		const userCount = await this._dbContext.userRepository.count();
		const isFirstUser = userCount === 0;
		if (companies.length > 1 || (companies.length === 0 && !isFirstUser)) {
			await this.recordAudit(
				email,
				null,
				SignInStatusEnum.FAILED,
				ipAddress,
				userAgent,
				Messages.TRUSTED_HEADER_NO_SINGLE_COMPANY,
			);
			throw new ForbiddenException(Messages.TRUSTED_HEADER_NO_SINGLE_COMPANY);
		}

		let company = companies[0];
		if (!company) {
			const newCompany = new CompanyInfoEntity();
			newCompany.id = Encryptor.generateUUID();
			company = await this._dbContext.companyInfoRepository.save(newCompany);
		}

		const newUser = await this._dbContext.userRepository.saveRegisteringUser({
			email,
			gclidValue: null,
			password: null,
			isActive: true,
			name: email.split('@')[0],
			role: isFirstUser ? UserRoleEnum.ADMIN : UserRoleEnum.USER,
		});
		newUser.company = company;
		const savedUser = await this._dbContext.userRepository.saveUserEntity(newUser);
		console.info(`Header authentication created the user ${savedUser.id} with the role ${savedUser.role}`);
		return savedUser;
	}

	private async recordAudit(
		email: string,
		userId: string | null,
		status: SignInStatusEnum,
		ipAddress?: string,
		userAgent?: string,
		failureReason?: string,
	): Promise<void> {
		try {
			await this.signInAuditService.createSignInAuditRecord({
				email,
				userId,
				status,
				signInMethod: SignInMethodEnum.TRUSTED_HEADER,
				ipAddress,
				userAgent,
				failureReason,
			});
		} catch (e) {
			console.error('Failed to record sign-in audit:', e);
		}
	}
}
