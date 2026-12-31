import { ForbiddenException, Inject, Injectable, Logger } from '@nestjs/common';
import AbstractUseCase from '../../../common/abstract-use.case.js';
import { IGlobalDatabaseContext } from '../../../common/application/global-database-context.interface.js';
import { BaseType } from '../../../common/data-injection.tokens.js';
import { CompanyInfoEntity } from '../../../entities/company-info/company-info.entity.js';
import { ConnectionEntity } from '../../../entities/connection/connection.entity.js';
import { DemoDataService } from '../../../entities/demo-data/demo-data.service.js';
import { EmailService } from '../../../entities/email/email/email.service.js';
import { RegisterUserDs } from '../../../entities/user/application/data-structures/register-user-ds.js';
import { SaasUsualUserRegisterDS } from '../../../entities/user/application/data-structures/usual-register-user.ds.js';
import { UserRoleEnum } from '../../../entities/user/enums/user-role.enum.js';
import { UserEntity } from '../../../entities/user/user.entity.js';
import { EmailAlreadyRegisteredException } from '../../../exceptions/custom-exceptions/email-already-registered.exception.js';
import { Messages } from '../../../exceptions/text/messages.js';
import { Constants } from '../../../helpers/constants/constants.js';
import { ValidationHelper } from '../../../helpers/validators/validation-helper.js';
import { SaasRegisteredUserRO } from '../data-structures/saas-email-flows.dtos.js';
import { ISaasRegisterUser } from './saas-use-cases.interface.js';

@Injectable()
export class SaasUsualRegisterUseCase
	extends AbstractUseCase<SaasUsualUserRegisterDS, SaasRegisteredUserRO>
	implements ISaasRegisterUser
{
	private readonly logger = new Logger(SaasUsualRegisterUseCase.name);

	constructor(
		@Inject(BaseType.GLOBAL_DB_CONTEXT)
		protected _dbContext: IGlobalDatabaseContext,
		private readonly emailService: EmailService,
		private readonly demoDataService: DemoDataService,
	) {
		super();
	}

	protected async implementation(userData: SaasUsualUserRegisterDS): Promise<SaasRegisteredUserRO> {
		const { email, password, gclidValue, name, companyId, companyName, emailVerificationLinkBase, suppressEmail } =
			userData;
		const userCompany = await this._dbContext.companyInfoRepository.findCompanyInfoWithUsersById(companyId);
		// Plan 108: a banned company gets no new member. The check is before the save, so a refused
		// registration leaves no user row. The saas sends a new company id for each registration.
		// So this branch is a safety net for a caller that sends the id of a company that exists.
		if (userCompany?.bannedAt) {
			throw new ForbiddenException(Messages.COMPANY_BANNED);
		}

		const registerUserData: RegisterUserDs = {
			email: email,
			password: password,
			isActive: false,
			gclidValue: gclidValue,
			name: name,
		};

		// One account per address (plan 53): the saas mints a fresh company for every registration.
		// So a per-company lookup could never find anything. The check is across ALL companies and
		// providers. It shares the lock with the insert, so two concurrent sign-ups of one
		// address cannot both pass. Existing duplicates (invitations, legacy rows) are untouched.
		const savedUser = await this._dbContext.userRepository.withRegistrationEmailLock(email, async () => {
			const existingUser = await this._dbContext.userRepository.findAnyUserWithEmail(email);
			if (existingUser) {
				this.logger.log(
					`SaaS registration rejected: address already belongs to user ${existingUser.id} in company ${
						existingUser.company?.id ?? 'none'
					} (provider ${existingUser.externalRegistrationProvider ?? 'password'}); requested company ${companyId}`,
				);
				throw new EmailAlreadyRegisteredException(existingUser.externalRegistrationProvider);
			}
			return await this._dbContext.userRepository.saveRegisteringUser(registerUserData);
		});

		const createdTestConnections = await this.demoDataService.createDemoDataForUser(savedUser.id);

		// The company id is minted by the saas (its row already exists there); the core mirrors it
		// under the same id. Logged so a later "company not found" can be matched to this moment.
		if (userCompany) {
			userCompany.users.push(savedUser);
			await this._dbContext.companyInfoRepository.save(userCompany);
			// A ban can arrive after the first check. The ban stamps the company row first, so this
			// second read sees it. The new member then gets the stamp, and the call gets a refusal.
			const companyNow = await this._dbContext.companyInfoRepository.findOne({
				where: { id: companyId },
				select: { id: true, bannedAt: true },
			});
			if (companyNow?.bannedAt) {
				await this._dbContext.userRepository.banUsersInCompany(companyId, companyNow.bannedAt);
				throw new ForbiddenException(Messages.COMPANY_BANNED);
			}
			this.logger.log(`SaaS registration: user ${savedUser.id} joined existing core company ${companyId}`);
		} else {
			await this.registerEmptyCompany(savedUser, createdTestConnections, companyId, companyName);
			this.logger.log(`SaaS registration: user ${savedUser.id} registered, core company ${companyId} created`);
		}

		const { rawToken } = await this._dbContext.emailVerificationRepository.createOrUpdateEmailVerification(savedUser);

		const registeredUserRO: SaasRegisteredUserRO = {
			id: savedUser.id,
			createdAt: savedUser.createdAt,
			isActive: savedUser.isActive,
			email: savedUser.email,
			intercom_hash: undefined,
			name: savedUser.name,
			role: savedUser.role,
			is_2fa_enabled: false,
			suspended: false,
			externalRegistrationProvider: savedUser.externalRegistrationProvider,
			show_test_connections: savedUser.showTestConnections,
		};

		// Trigger inversion (plan 15 Phase 2): the SaaS caller builds the link and sends the
		// confirmation itself. Hand back the raw token instead of the letter (and never log it).
		if (suppressEmail) {
			registeredUserRO.emailPayload = {
				type: 'email_confirmation',
				to: savedUser.email,
				rawToken,
			};
			return registeredUserRO;
		}

		// The satellite may route the confirmation link through itself (SiteNova). A disallowed or
		// malformed base silently falls back to the legacy link. Never fail the registration over it.
		// Custom domains retired (plan 46): the legacy link is built on the default domain.
		const verificationLinkBase = ValidationHelper.resolveEmailVerificationLinkBase(
			emailVerificationLinkBase,
			Constants.EMAIL_LINK_PATHS.EMAIL_VERIFICATION,
		);

		await this.emailService.sendEmailConfirmation(savedUser.email, rawToken, null, verificationLinkBase);

		return registeredUserRO;
	}

	private async registerEmptyCompany(
		savedUser: UserEntity,
		testConnections: Array<ConnectionEntity>,
		companyId: string,
		companyName: string | undefined,
	): Promise<CompanyInfoEntity> {
		if (!companyName) {
			companyName = 'New Company';
		}
		const newCompanyInfo = new CompanyInfoEntity();
		newCompanyInfo.id = companyId;
		newCompanyInfo.name = companyName;
		newCompanyInfo.show_test_connections = true;
		newCompanyInfo.connections = [...testConnections];
		const savedCompanyInfo = await this._dbContext.companyInfoRepository.save(newCompanyInfo);
		savedUser.company = savedCompanyInfo;
		savedUser.role = UserRoleEnum.ADMIN;
		await this._dbContext.userRepository.saveUserEntity(savedUser);
		return savedCompanyInfo;
	}
}
