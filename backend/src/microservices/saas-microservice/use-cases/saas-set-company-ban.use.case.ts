import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import AbstractUseCase from '../../../common/abstract-use.case.js';
import { IGlobalDatabaseContext } from '../../../common/application/global-database-context.interface.js';
import { BaseType } from '../../../common/data-injection.tokens.js';
import { Messages } from '../../../exceptions/text/messages.js';
import { SaasCompanyBanRO, SaasSetCompanyBanDs } from '../data-structures/saas-company-ban.dtos.js';
import { ISaasSetCompanyBan } from './saas-use-cases.interface.js';

// The moderation ban of a company and of each of its users (plan 108). The saas owns the
// operation. This use case writes the two columns that the core reads: `company_info.bannedAt`
// and `user.bannedAt`.
//
// The writes are two UPDATE statements with no transaction around them. Each one is idempotent,
// and the saas calls again after a failure. A ban keeps the first timestamp of the company. It
// also stamps a user row that an earlier, failed call left with a null value.
//
// The company row goes first, then the user rows. The acceptance of an invitation reads the
// company row again after it saves the member. With this order, a member that the user statement
// did not see always finds the stamp on the company row. The unban uses the same order.
@Injectable()
export class SaasSetCompanyBanUseCase
	extends AbstractUseCase<SaasSetCompanyBanDs, SaasCompanyBanRO>
	implements ISaasSetCompanyBan
{
	constructor(
		@Inject(BaseType.GLOBAL_DB_CONTEXT)
		protected _dbContext: IGlobalDatabaseContext,
	) {
		super();
	}

	protected async implementation(inputData: SaasSetCompanyBanDs): Promise<SaasCompanyBanRO> {
		const { companyId, banned } = inputData;
		const company = await this._dbContext.companyInfoRepository.findCompanyInfoWithUsersById(companyId);
		if (!company) {
			throw new NotFoundException(Messages.COMPANY_NOT_FOUND);
		}
		const companyUsers = company.users ?? [];
		const users = companyUsers.map((user) => ({ id: user.id, email: user.email ?? null }));

		if (banned) {
			const bannedAt = company.bannedAt ?? inputData.bannedAt ?? new Date();
			const changed = !company.bannedAt || companyUsers.some((user) => !user.bannedAt);
			if (!company.bannedAt) {
				await this._dbContext.companyInfoRepository.update({ id: companyId }, { bannedAt });
			}
			await this._dbContext.userRepository.banUsersInCompany(companyId, bannedAt);
			return { companyId, bannedAt, changed, users };
		}

		const changed = Boolean(company.bannedAt) || companyUsers.some((user) => Boolean(user.bannedAt));
		if (company.bannedAt) {
			await this._dbContext.companyInfoRepository.update({ id: companyId }, { bannedAt: null });
		}
		await this._dbContext.userRepository.unbanUsersInCompany(companyId);
		return { companyId, bannedAt: null, changed, users };
	}
}
