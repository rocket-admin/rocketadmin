import { createHash, timingSafeEqual } from 'node:crypto';
import {
	Body,
	Controller,
	ForbiddenException,
	Get,
	HttpStatus,
	Inject,
	NotFoundException,
	Post,
	Put,
	Req,
	Res,
	UseGuards,
	UseInterceptors,
} from '@nestjs/common';
import { ApiBody, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { Request, Response } from 'express';
import { UseCaseType } from '../common/data-injection.tokens.js';
import { SlugUuid } from '../decorators/slug-uuid.decorator.js';
import { UserId } from '../decorators/user-id.decorator.js';
import { SimpleFoundUserInfoDs } from '../entities/user/dto/found-user.dto.js';
import { ITokenExp, TokenExpDs } from '../entities/user/utils/generate-gwt-token.js';
import { getCookieDomainOptions } from '../entities/user/utils/get-cookie-domain-options.js';
import { InTransactionEnum } from '../enums/in-transaction.enum.js';
import { Messages } from '../exceptions/text/messages.js';
import { CompanyAdminGuard } from '../guards/company-admin.guard.js';
import { isTest } from '../helpers/app/is-test.js';
import { Constants } from '../helpers/constants/constants.js';
import { SentryInterceptor } from '../interceptors/sentry.interceptor.js';
import { SuccessResponse } from '../microservices/saas-microservice/data-structures/common-responce.ds.js';
import { appConfig } from '../shared/config/app-config.js';
import { CreateInitialUserDto } from './application/dto/create-initial-admin-user.dto.js';
import { UpdateUserEmailAsAdminDto } from './application/dto/update-user-email-as-admin.dto.js';
import { UpdateUserPasswordAsAdminDto } from './application/dto/update-user-password-as-admin.dto.js';
import { IsConfiguredRo } from './application/responce-objects/is-configured.ro.js';
import {
	ICreateInitialUserUseCase,
	IIsConfiguredUseCase,
	ITrustedHeaderLoginUseCase,
	IUpdateUserEmailAsAdminUseCase,
	IUpdateUserPasswordAsAdminUseCase,
} from './application/use-cases/selfhosted-use-cases.interfaces.js';

/** The header that carries `TRUSTED_AUTH_PROXY_SECRET`. Node.js gives header names in lower case. */
export const TRUSTED_PROXY_SECRET_HEADER = 'x-rocketadmin-proxy-secret';

@UseInterceptors(SentryInterceptor)
@Controller('selfhosted')
@ApiTags('Selfhosted Operations')
export class SelfHostedOperationsController {
	constructor(
		@Inject(UseCaseType.IS_CONFIGURED)
		private readonly isConfiguredUseCase: IIsConfiguredUseCase,
		@Inject(UseCaseType.CREATE_INITIAL_USER)
		private readonly createInitialUserUseCase: ICreateInitialUserUseCase,
		@Inject(UseCaseType.SELFHOSTED_UPDATE_USER_PASSWORD)
		private readonly updateUserPasswordAsAdminUseCase: IUpdateUserPasswordAsAdminUseCase,
		@Inject(UseCaseType.SELFHOSTED_UPDATE_USER_EMAIL)
		private readonly updateUserEmailAsAdminUseCase: IUpdateUserEmailAsAdminUseCase,
		@Inject(UseCaseType.TRUSTED_HEADER_LOGIN)
		private readonly trustedHeaderLoginUseCase: ITrustedHeaderLoginUseCase,
	) {}

	@Get('/is-configured')
	@ApiOperation({ summary: 'Check if self-hosted instance is configured' })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Returns whether the instance is configured',
		type: IsConfiguredRo,
	})
	public async isConfigured(): Promise<IsConfiguredRo> {
		return await this.isConfiguredUseCase.execute(undefined, InTransactionEnum.OFF);
	}

	@Post('/initial-user')
	@ApiOperation({ summary: 'Create initial user for self-hosted instance' })
	@ApiBody({ type: CreateInitialUserDto })
	@ApiResponse({
		status: HttpStatus.CREATED,
		description: 'Initial user created successfully',
		type: SimpleFoundUserInfoDs,
	})
	@ApiResponse({
		status: HttpStatus.BAD_REQUEST,
		description: 'Instance already configured or endpoint not available in SaaS mode',
	})
	public async createInitialUser(@Body() createInitialUserDto: CreateInitialUserDto): Promise<SimpleFoundUserInfoDs> {
		return await this.createInitialUserUseCase.execute(createInitialUserDto, InTransactionEnum.OFF);
	}

	// The frontend calls this route at start when it has no session. A trusted proxy, for example
	// Tailscale Serve, puts the email of the user in the header that `TRUSTED_AUTH_HEADER` names.
	@Post('/header-login')
	@Throttle({ default: { limit: isTest() ? 200 : 30, ttl: 60000 } })
	@ApiOperation({ summary: 'Sign in with the user email from a trusted proxy header (self-hosted only)' })
	@ApiResponse({ status: HttpStatus.CREATED, description: 'Signed in.', type: TokenExpDs })
	@ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'Header authentication is not enabled' })
	@ApiResponse({ status: HttpStatus.FORBIDDEN, description: 'No header, or no matching user' })
	public async headerLogin(
		@Req() request: Request,
		@Res({ passthrough: true }) response: Response,
	): Promise<ITokenExp> {
		const headerName = appConfig.auth.trustedAuthHeader;
		if (!headerName) {
			throw new NotFoundException(Messages.TRUSTED_HEADER_LOGIN_DISABLED);
		}
		const proxySecret = appConfig.auth.trustedAuthProxySecret;
		if (proxySecret && !isSameSecret(readHeader(request, TRUSTED_PROXY_SECRET_HEADER), proxySecret)) {
			throw new ForbiddenException(Messages.TRUSTED_HEADER_PROXY_SECRET_INVALID);
		}
		const email = readHeader(request, headerName);
		if (!email) {
			throw new ForbiddenException(Messages.TRUSTED_HEADER_MISSING);
		}

		const tokenInfo = await this.trustedHeaderLoginUseCase.execute(
			{
				email,
				autoCreateUsers: appConfig.auth.trustedAuthAutoCreateUsers,
				ipAddress: (request.headers['x-forwarded-for'] as string) || request.ip,
				userAgent: request.headers['user-agent'] as string,
			},
			InTransactionEnum.OFF,
		);

		response.cookie(Constants.JWT_COOKIE_KEY_NAME, tokenInfo.token, {
			httpOnly: true,
			secure: true,
			expires: tokenInfo.exp,
			...getCookieDomainOptions(request.hostname),
		});
		response.cookie(Constants.ROCKETADMIN_AUTHENTICATED_COOKIE, tokenInfo.exp.getTime(), {
			httpOnly: false,
			expires: tokenInfo.exp,
			...getCookieDomainOptions(request.hostname),
		});
		return { expires: tokenInfo.exp, isTemporary: tokenInfo.isTemporary };
	}

	// Plan 15 Phase 6 (rev 5): admin-managed replacement for the email-based password
	// recovery flow, which does not exist self-hosted.
	@UseGuards(CompanyAdminGuard)
	@Put('/users/:userId/password')
	@ApiOperation({ summary: 'Set a new password for a user of the admin`s company (self-hosted only)' })
	@ApiBody({ type: UpdateUserPasswordAsAdminDto })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Password updated successfully',
		type: SuccessResponse,
	})
	public async updateUserPassword(
		@UserId() callerUserId: string,
		@SlugUuid('userId') targetUserId: string,
		@Body() dto: UpdateUserPasswordAsAdminDto,
	): Promise<SuccessResponse> {
		return await this.updateUserPasswordAsAdminUseCase.execute(
			{ callerUserId, targetUserId, newPassword: dto.newPassword },
			InTransactionEnum.OFF,
		);
	}

	// Plan 15 Phase 6 (rev 5): admin-managed replacement for the email-change verification
	// flow, which does not exist self-hosted.
	@UseGuards(CompanyAdminGuard)
	@Put('/users/:userId/email')
	@ApiOperation({ summary: 'Set a new email for a user of the admin`s company (self-hosted only)' })
	@ApiBody({ type: UpdateUserEmailAsAdminDto })
	@ApiResponse({
		status: HttpStatus.OK,
		description: 'Email updated successfully',
		type: SuccessResponse,
	})
	public async updateUserEmail(
		@UserId() callerUserId: string,
		@SlugUuid('userId') targetUserId: string,
		@Body() dto: UpdateUserEmailAsAdminDto,
	): Promise<SuccessResponse> {
		return await this.updateUserEmailAsAdminUseCase.execute(
			{ callerUserId, targetUserId, newEmail: dto.newEmail },
			InTransactionEnum.OFF,
		);
	}
}

function readHeader(request: Request, name: string): string | undefined {
	const rawValue = request.headers[name];
	return (Array.isArray(rawValue) ? rawValue[0] : rawValue)?.trim() || undefined;
}

/** Compares in constant time. The hashes have the same length, so `timingSafeEqual` accepts them. */
function isSameSecret(received: string | undefined, expected: string): boolean {
	if (!received) {
		return false;
	}
	const hash = (value: string) => createHash('sha256').update(value).digest();
	return timingSafeEqual(hash(received), hash(expected));
}
