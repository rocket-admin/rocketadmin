import '../../utils/set-trusted-auth-header-env.js';
import { faker } from '@faker-js/faker';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import test from 'ava';
import { ValidationError } from 'class-validator';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { ApplicationModule } from '../../../src/app.module.js';
import { BaseType } from '../../../src/common/data-injection.tokens.js';
import { CompanyInfoEntity } from '../../../src/entities/company-info/company-info.entity.js';
import { WinstonLogger } from '../../../src/entities/logging/winston-logger.js';
import { UserRoleEnum } from '../../../src/entities/user/enums/user-role.enum.js';
import { UserEntity } from '../../../src/entities/user/user.entity.js';
import { buildRegisteringUser } from '../../../src/entities/user/utils/build-registering-user.util.js';
import { AllExceptionsFilter } from '../../../src/exceptions/all-exceptions.filter.js';
import { ValidationException } from '../../../src/exceptions/custom-exceptions/validation-exception.js';
import { Messages } from '../../../src/exceptions/text/messages.js';
import { Cacher } from '../../../src/helpers/cache/cacher.js';
import { Constants } from '../../../src/helpers/constants/constants.js';
import { DatabaseModule } from '../../../src/shared/database/database.module.js';
import { DatabaseService } from '../../../src/shared/database/database.service.js';
import { setSaasEnvVariable } from '../../utils/set-saas-env-variable.js';

let app: INestApplication;
const currentTest = 'POST /selfhosted/header-login';

// The self-hosted module exists only when IS_SAAS is unset at import time.
const SELFHOSTED_MODULE_UNAVAILABLE = !!process.env.IS_SAAS;

test.beforeEach(async () => {
	if (SELFHOSTED_MODULE_UNAVAILABLE) {
		return;
	}
	setSaasEnvVariable();
	const moduleFixture = await Test.createTestingModule({
		imports: [ApplicationModule, DatabaseModule],
		providers: [DatabaseService],
	}).compile();
	app = moduleFixture.createNestApplication();
	app.use(cookieParser());
	app.useGlobalFilters(new AllExceptionsFilter(app.get(WinstonLogger)));
	app.useGlobalPipes(
		new ValidationPipe({
			exceptionFactory(validationErrors: ValidationError[] = []) {
				return new ValidationException(validationErrors);
			},
		}),
	);
	await app.init();
	app.getHttpServer().listen(0);
});

test.afterEach(async () => {
	if (SELFHOSTED_MODULE_UNAVAILABLE) {
		return;
	}
	try {
		await Cacher.clearAllCache();
		await app.close();
	} catch (e) {
		console.error('After tests error ' + e);
	}
});

function skipUnavailable(t: { log: (msg: string) => void; pass: () => void }): boolean {
	if (SELFHOSTED_MODULE_UNAVAILABLE) {
		t.log('skipped: selfhosted module unavailable (IS_SAAS was set when the app module was imported)');
		t.pass();
		return true;
	}
	return false;
}

async function createUser(overrides: Partial<UserEntity> = {}): Promise<UserEntity> {
	const dataSource = app.get<DataSource>(BaseType.DATA_SOURCE);
	const userRepository = dataSource.getRepository(UserEntity);
	const companyRepository = dataSource.getRepository(CompanyInfoEntity);
	const company = new CompanyInfoEntity();
	company.id = faker.string.uuid();
	const savedCompany = await companyRepository.save(company);
	const user = buildRegisteringUser({
		email: faker.internet.email().toLowerCase(),
		password: 'test12345',
		isActive: true,
		gclidValue: null,
		name: 'Header User',
		role: UserRoleEnum.ADMIN,
	});
	Object.assign(user, overrides);
	user.company = savedCompany;
	return await userRepository.save(user);
}

function headerLogin(email?: string): request.Test {
	const req = request(app.getHttpServer()).post('/selfhosted/header-login').set('Accept', 'application/json');
	return email === undefined ? req : req.set('Tailscale-User-Login', email);
}

test.serial(`${currentTest} signs in an existing user and sets the session cookies`, async (t) => {
	if (skipUnavailable(t)) return;
	const user = await createUser();

	const result = await headerLogin(user.email.toUpperCase());
	t.is(result.status, 201, result.text);
	const body = JSON.parse(result.text);
	t.false(body.isTemporary);
	t.truthy(body.expires);

	const cookies = ([] as Array<string>).concat(result.headers['set-cookie'] ?? []);
	const session = cookies.find((cookie) => cookie.startsWith(`${Constants.JWT_COOKIE_KEY_NAME}=`));
	t.truthy(session);
	t.truthy(cookies.find((cookie) => cookie.startsWith(`${Constants.ROCKETADMIN_AUTHENTICATED_COOKIE}=`)));

	const profile = await request(app.getHttpServer())
		.get('/user/')
		.set('Cookie', session.split(';')[0])
		.set('Accept', 'application/json');
	t.is(profile.status, 200, profile.text);
	t.is(JSON.parse(profile.text).email, user.email);
});

test.serial(`${currentTest} refuses a request without the header with 403`, async (t) => {
	if (skipUnavailable(t)) return;
	const result = await headerLogin();
	t.is(result.status, 403);
	t.is(JSON.parse(result.text).message, Messages.TRUSTED_HEADER_MISSING);
});

test.serial(`${currentTest} refuses an unknown email with 403 and creates no user`, async (t) => {
	if (skipUnavailable(t)) return;
	const email = faker.internet.email().toLowerCase();
	const result = await headerLogin(email);
	t.is(result.status, 403);
	t.is(JSON.parse(result.text).message, Messages.TRUSTED_HEADER_USER_NOT_FOUND);
	const dataSource = app.get<DataSource>(BaseType.DATA_SOURCE);
	t.is(await dataSource.getRepository(UserEntity).countBy({ email }), 0);
});

test.serial(`${currentTest} refuses a suspended user and a user with 2FA`, async (t) => {
	if (skipUnavailable(t)) return;
	const suspended = await createUser({ suspended: true });
	const suspendedResult = await headerLogin(suspended.email);
	t.is(suspendedResult.status, 403);
	t.is(JSON.parse(suspendedResult.text).message, Messages.ACCOUNT_SUSPENDED);

	const withOtp = await createUser({ isOTPEnabled: true });
	const otpResult = await headerLogin(withOtp.email);
	t.is(otpResult.status, 403);
	t.is(JSON.parse(otpResult.text).message, Messages.TRUSTED_HEADER_OTP_ENABLED);
});
