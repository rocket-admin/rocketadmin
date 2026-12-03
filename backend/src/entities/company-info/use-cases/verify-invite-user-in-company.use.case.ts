import { ForbiddenException, HttpException, HttpStatus, Inject, Injectable, Scope } from '@nestjs/common';
import AbstractUseCase from '../../../common/abstract-use.case.js';
import { IGlobalDatabaseContext } from '../../../common/application/global-database-context.interface.js';
import { BaseType } from '../../../common/data-injection.tokens.js';
import { Messages } from '../../../exceptions/text/messages.js';
import { Encryptor } from '../../../helpers/encryption/encryptor.js';
import { generateGwtToken } from '../../user/utils/generate-gwt-token.js';
import { get2FaScope } from '../../user/utils/is-jwt-scope-need.util.js';
import {
	AcceptedCompanyInvitationDs,
	AcceptUserValidationInCompany,
} from '../application/data-structures/accept-user-invitation-in-company.ds.js';
import { IVerifyInviteUserInCompanyAndConnectionGroup } from './company-info-use-cases.interface.js';

@Injectable({ scope: Scope.REQUEST })
export class VerifyInviteUserInCompanyAndConnectionGroupUseCase
	extends AbstractUseCase<AcceptUserValidationInCompany, AcceptedCompanyInvitationDs>
	implements IVerifyInviteUserInCompanyAndConnectionGroup
{
	constructor(
		@Inject(BaseType.GLOBAL_DB_CONTEXT)
		protected _dbContext: IGlobalDatabaseContext,
	) {
		super();
	}

	protected async implementation(inputData: AcceptUserValidationInCompany): Promise<AcceptedCompanyInvitationDs> {
		const { verificationString, userPassword, userName } = inputData;
		const hashedToken = Encryptor.hashVerificationToken(verificationString);
		const foundInvitation =
			await this._dbContext.invitationInCompanyRepository.findNonExpiredInvitationInCompanyWithUsersByVerificationString(
				hashedToken,
			);
		if (!foundInvitation) {
			throw new HttpException(
				{
					message: Messages.VERIFICATION_LINK_INCORRECT,
				},
				HttpStatus.BAD_REQUEST,
			);
		}
		// Plan 108: a banned company gets no new member. Without this check, an invitation from before
		// the ban creates a user row that has no ban stamp.
		if (foundInvitation.company?.bannedAt) {
			throw new ForbiddenException(Messages.COMPANY_BANNED);
		}
		const {
			company: { users, id: companyId },
			groupId,
			role,
		} = foundInvitation;
		if (!foundInvitation.invitedUserEmail) {
			throw new HttpException(
				{
					message: Messages.VERIFICATION_LINK_INCORRECT,
				},
				HttpStatus.BAD_REQUEST,
			);
		}
		const invitedUserEmail = foundInvitation.invitedUserEmail.toLowerCase();
		const foundUser = users.find((user) => user.email === invitedUserEmail);
		if (foundUser?.isActive) {
			throw new HttpException(
				{
					message: Messages.USER_ALREADY_ADDED_IN_COMPANY,
				},
				HttpStatus.BAD_REQUEST,
			);
		}
		if (foundUser) {
			foundUser.isActive = true;
			foundUser.role = role;
			await this._dbContext.userRepository.saveUserEntity(foundUser);
			await this.refuseWhenCompanyGotBanned(companyId);
			const tokenInfo = generateGwtToken(
				foundUser,
				get2FaScope(foundUser, foundInvitation.company),
				foundInvitation.company?.id,
			);
			return {
				...tokenInfo,
				userId: foundUser.id,
				userEmail: foundUser.email,
				userName: foundUser.name ?? null,
				companyId,
			};
		}
		const newUser = await this._dbContext.userRepository.saveRegisteringUser({
			email: invitedUserEmail,
			gclidValue: null,
			password: userPassword,
			isActive: true,
			role,
			name: userName,
		});
		newUser.company = foundInvitation.company;
		const savedUser = await this._dbContext.userRepository.saveUserEntity(newUser);
		await this.refuseWhenCompanyGotBanned(companyId);
		if (groupId) {
			const foundGroup = await this._dbContext.groupRepository.findGroupByIdWithConnectionAndUsers(groupId);
			if (!foundGroup || !foundGroup.users) {
				throw new HttpException(
					{
						message: Messages.GROUP_NOT_FOUND,
					},
					HttpStatus.BAD_REQUEST,
				);
			}
			const userAlreadyIngroup = foundGroup.users.find(
				(user) => user.email.toLowerCase() === savedUser.email.toLowerCase(),
			);
			if (!userAlreadyIngroup) {
				foundGroup.users.push(savedUser);
				await this._dbContext.groupRepository.saveNewOrUpdatedGroup(foundGroup);
			}
		}
		await this._dbContext.invitationInCompanyRepository.remove(foundInvitation);
		const tokenInfo = generateGwtToken(
			newUser,
			get2FaScope(newUser, foundInvitation.company),
			foundInvitation.company?.id,
		);
		return {
			...tokenInfo,
			userId: savedUser.id,
			userEmail: savedUser.email,
			userName: savedUser.name ?? null,
			companyId,
		};
	}

	// Plan 108: a ban can arrive between the first check and the save of the member. The ban stamps
	// the company row before the user rows. So this second read, after the save, sees each ban that
	// did not stamp the new member. The member then gets the stamp, and the call gets no session.
	private async refuseWhenCompanyGotBanned(companyId: string): Promise<void> {
		const company = await this._dbContext.companyInfoRepository.findOne({
			where: { id: companyId },
			select: { id: true, bannedAt: true },
		});
		if (company?.bannedAt) {
			await this._dbContext.userRepository.banUsersInCompany(companyId, company.bannedAt);
			throw new ForbiddenException(Messages.COMPANY_BANNED);
		}
	}
}
