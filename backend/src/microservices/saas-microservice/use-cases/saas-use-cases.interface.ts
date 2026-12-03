import { FoundUserEmailCompaniesInfoDs } from '../../../entities/company-info/application/data-structures/found-company-info.ds.js';
import { CompanyInfoEntity } from '../../../entities/company-info/company-info.entity.js';
import { CreatedConnectionDTO } from '../../../entities/connection/application/dto/created-connection.dto.js';
import { UsualLoginDs } from '../../../entities/user/application/data-structures/usual-login.ds.js';
import { SaasUsualUserRegisterDS } from '../../../entities/user/application/data-structures/usual-register-user.ds.js';
import { FoundUserDto } from '../../../entities/user/dto/found-user.dto.js';
import { UserEntity } from '../../../entities/user/user.entity.js';
import { InTransactionEnum } from '../../../enums/in-transaction.enum.js';
import { CreatedConnectionResponse, SuccessResponse } from '../data-structures/common-responce.ds.js';
import { CreateConnectionForHostedDbDto } from '../data-structures/create-connecttion-for-selfhosted-db.dto.js';
import { DeleteConnectionForHostedDbDto } from '../data-structures/delete-connection-for-hosted-db.dto.js';
import { FoundConnectionInfoRO } from '../data-structures/found-connection-info.ro.js';
import { FoundUserInfoRO, FoundUserInfoWithoutCompanyRO } from '../data-structures/found-user-info.ro.js';
import { GetConnectionsInfoByIdsDS } from '../data-structures/get-connections-info-by-ids.ds.js';
import { GetHostedConnectionCredentialsDto } from '../data-structures/get-hosted-connection-credentials.dto.js';
import { GetUserInfoByIdDS } from '../data-structures/get-user-info.ds.js';
import { GetUsersInfosByEmailDS } from '../data-structures/get-users-infos-by-email.ds.js';
import { HostedConnectionCredentialsRO } from '../data-structures/hosted-connection-credentials.ro.js';
import { RegisterCompanyWebhookDS } from '../data-structures/register-company.ds.js';
import { RegisteredCompanyDS } from '../data-structures/registered-company.ds.js';
import { SaasCompanyBanRO, SaasSetCompanyBanDs } from '../data-structures/saas-company-ban.dtos.js';
import { SaasRegisteredUserRO } from '../data-structures/saas-email-flows.dtos.js';
import { SaasOtpLoginDs } from '../data-structures/saas-otp-login.ds.js';
import { SaasRegisterUserWithGithub } from '../data-structures/saas-register-user-with-github.js';
import { SaasRegisterUserWithGoogleDS } from '../data-structures/sass-register-user-with-google.js';
import { UpdateHostedConnectionPasswordDto } from '../data-structures/update-hosted-connection-password.dto.js';

export interface ICompanyRegistration {
	execute(inputData: RegisterCompanyWebhookDS): Promise<RegisteredCompanyDS>;
}

export interface IGetUserInfo {
	execute(userData: GetUserInfoByIdDS): Promise<FoundUserInfoRO>;
}

export interface ISaasGetUsersInfosByEmail {
	execute(userData: GetUsersInfosByEmailDS): Promise<FoundUserInfoWithoutCompanyRO[]>;
}

export interface ISaasRegisterUser {
	execute(userData: SaasUsualUserRegisterDS): Promise<SaasRegisteredUserRO>;
}

export interface ISaasUsualLoginUser {
	execute(userData: UsualLoginDs, inTransaction?: InTransactionEnum): Promise<FoundUserDto>;
}

export interface ISaasGetUserEmailCompanies {
	execute(userEmail: string): Promise<Array<FoundUserEmailCompaniesInfoDs>>;
}

export interface ILoginUserWithGoogle {
	execute(inputData: SaasRegisterUserWithGoogleDS, inTransaction: InTransactionEnum): Promise<UserEntity>;
}

export interface ILoginUserWithGitHub {
	execute(userData: SaasRegisterUserWithGithub): Promise<UserEntity>;
}

export interface ISaaSGetCompanyInfoByUserId {
	execute(userId: string): Promise<CompanyInfoEntity>;
}

export interface ICreateConnectionForHostedDb {
	execute(inputData: CreateConnectionForHostedDbDto): Promise<CreatedConnectionResponse>;
}

export interface IDeleteConnectionForHostedDb {
	execute(inputData: DeleteConnectionForHostedDbDto): Promise<CreatedConnectionDTO>;
}

export interface IUpdateHostedConnectionPassword {
	execute(inputData: UpdateHostedConnectionPasswordDto): Promise<SuccessResponse>;
}

export interface IGetConnectionsInfoByIds {
	execute(inputData: GetConnectionsInfoByIdsDS): Promise<Array<FoundConnectionInfoRO>>;
}

export interface IGetHostedConnectionCredentials {
	execute(inputData: GetHostedConnectionCredentialsDto): Promise<HostedConnectionCredentialsRO>;
}

export interface ISaasOtpLogin {
	execute(inputData: SaasOtpLoginDs, inTransaction: InTransactionEnum): Promise<FoundUserDto>;
}

// Plan 108: the ban of a company and of its users, and the removal of that ban.
export interface ISaasSetCompanyBan {
	execute(inputData: SaasSetCompanyBanDs, inTransaction?: InTransactionEnum): Promise<SaasCompanyBanRO>;
}
