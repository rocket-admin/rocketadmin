import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import AbstractUseCase from '../../../common/abstract-use.case.js';
import { IGlobalDatabaseContext } from '../../../common/application/global-database-context.interface.js';
import { BaseType } from '../../../common/data-injection.tokens.js';
import { generateGwtToken, IToken } from '../../../entities/user/utils/generate-gwt-token.js';
import { get2FaScope } from '../../../entities/user/utils/is-jwt-scope-need.util.js';
import { SignInMethodEnum } from '../../../entities/user-sign-in-audit/enums/sign-in-method.enum.js';
import { SignInStatusEnum } from '../../../entities/user-sign-in-audit/enums/sign-in-status.enum.js';
import { SignInAuditService } from '../../../entities/user-sign-in-audit/sign-in-audit.service.js';
import { Messages } from '../../../exceptions/text/messages.js';
import { TrustedHeaderLoginDs } from '../data-structures/trusted-header-login.ds.js';
import { ITrustedHeaderLoginUseCase } from './selfhosted-use-cases.interfaces.js';

/**
 * Signs in an existing user with the email that a trusted proxy put in a request header.
 *
 * The use case does not make new users. It refuses a suspended user and a user with
 * two-factor authentication, because the proxy does not ask for the second factor.
 * Refusals are 403, not 401, because the frontend goes to the login page after each 401.
 */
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
		const { ipAddress, userAgent } = inputData;
		const email = inputData.email.trim().toLowerCase();

		const foundUsers = await this._dbContext.userRepository.findAllUsersWithEmail(email);
		if (foundUsers.length === 0) {
			await this.recordAudit(email, null, SignInStatusEnum.FAILED, ipAddress, userAgent, Messages.USER_NOT_FOUND);
			throw new ForbiddenException(Messages.TRUSTED_HEADER_USER_NOT_FOUND);
		}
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

		const user = foundUsers[0];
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
