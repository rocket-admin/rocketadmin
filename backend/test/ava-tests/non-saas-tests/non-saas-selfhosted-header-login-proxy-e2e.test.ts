import '../../utils/set-trusted-auth-proxy-env.js';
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
import { TRUSTED_PROXY_SECRET_HEADER } from '../../../src/selfhosted-operations/selfhosted-operations.controller.js';
import { DatabaseModule } from '../../../src/shared/database/database.module.js';
import { DatabaseService } from '../../../src/shared/database/database.service.js';
import { setSaasEnvVariable } from '../../utils/set-saas-env-variable.js';

let app: INestApplication;
const currentTest = 'POST /selfhosted/header-login with a proxy secret and auto-create';
const PROXY_SECRET = 'test-proxy-secret';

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

function headerLogin(email: string, secret?: string): request.Test {
	const req = request(app.getHttpServer())
		.post('/selfhosted/header-login')
		.set('Accept', 'application/json')
		.set('Tailscale-User-Login', email);
	return secret === undefined ? req : req.set(TRUSTED_PROXY_SECRET_HEADER, secret);
}

test.serial(`${currentTest} refuses a request without the secret or with a wrong secret`, async (t) => {
	if (skipUnavailable(t)) return;
	const user = await createUser();
	for (const secret of [undefined, '', 'wrong-secret', `${PROXY_SECRET}x`]) {
		const result = await headerLogin(user.email, secret);
		t.is(result.status, 403, `secret ${JSON.stringify(secret)}`);
		t.is(JSON.parse(result.text).message, Messages.TRUSTED_HEADER_PROXY_SECRET_INVALID);
	}
});

test.serial(`${currentTest} signs in an existing user with the correct secret`, async (t) => {
	if (skipUnavailable(t)) return;
	const user = await createUser();
	const result = await headerLogin(user.email, PROXY_SECRET);
	t.is(result.status, 201, result.text);
	t.truthy(JSON.parse(result.text).expires);
});

test.serial(`${currentTest} refuses an invalid email`, async (t) => {
	if (skipUnavailable(t)) return;
	const result = await headerLogin('not-an-email, other@example.com', PROXY_SECRET);
	t.is(result.status, 403);
	t.is(JSON.parse(result.text).message, Messages.TRUSTED_HEADER_INVALID_EMAIL);
});

test.serial(`${currentTest} does not create a user when the instance has more than one company`, async (t) => {
	if (skipUnavailable(t)) return;
	await createUser();
	await createUser();
	const email = faker.internet.email().toLowerCase();
	const result = await headerLogin(email, PROXY_SECRET);
	t.is(result.status, 403);
	t.is(JSON.parse(result.text).message, Messages.TRUSTED_HEADER_NO_SINGLE_COMPANY);
	const dataSource = app.get<DataSource>(BaseType.DATA_SOURCE);
	t.is(await dataSource.getRepository(UserEntity).countBy({ email }), 0);
});
