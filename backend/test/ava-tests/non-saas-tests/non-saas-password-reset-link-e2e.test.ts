import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import test from 'ava';
import { ValidationError } from 'class-validator';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { ApplicationModule } from '../../../src/app.module.js';
import { BaseType } from '../../../src/common/data-injection.tokens.js';
import { EmailService } from '../../../src/entities/email/email/email.service.js';
import { WinstonLogger } from '../../../src/entities/logging/winston-logger.js';
import { UserEntity } from '../../../src/entities/user/user.entity.js';
import { PasswordResetEntity } from '../../../src/entities/user/user-password/password-reset.entity.js';
import { userPasswordResetCustomRepositoryExtension } from '../../../src/entities/user/user-password/repository/user-password-custom-repository-extension.js';
import { AllExceptionsFilter } from '../../../src/exceptions/all-exceptions.filter.js';
import { ValidationException } from '../../../src/exceptions/custom-exceptions/validation-exception.js';
import { Cacher } from '../../../src/helpers/cache/cacher.js';
import { Constants } from '../../../src/helpers/constants/constants.js';
import { ValidationHelper } from '../../../src/helpers/validators/validation-helper.js';
import { DatabaseModule } from '../../../src/shared/database/database.module.js';
import { DatabaseService } from '../../../src/shared/database/database.service.js';
import { registerUserAndReturnUserInfo } from '../../utils/register-user-and-return-user-info.js';
import { setSaasEnvVariable } from '../../utils/set-saas-env-variable.js';
import { TestUtils } from '../../utils/test.utils.js';

const RESET_PATH = Constants.EMAIL_LINK_PATHS.PASSWORD_RESET;
const ALLOWED_BASE = `https://app.sitenova.com${RESET_PATH}`;
const NEW_PASSWORD = 'N3w!#r@dY^e&7R4b5Ib@31iE4xbn';

type DispatchEmail = (type: string, to: string, params: Record<string, unknown>) => Promise<null>;

let app: INestApplication;
const sentLinks = new Map<string, string>();

test.before(async () => {
	setSaasEnvVariable();
	// The service sends nothing in the test environment, so record the link that it builds.
	(EmailService.prototype as unknown as { dispatchEmail: DispatchEmail }).dispatchEmail = async (_type, to, params) => {
		sentLinks.set(to, params.link as string);
		return null;
	};
	const moduleFixture = await Test.createTestingModule({
		imports: [ApplicationModule, DatabaseModule],
		providers: [DatabaseService, TestUtils],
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

test.after(async () => {
	try {
		await Cacher.clearAllCache();
		await app.close();
	} catch (e) {
		console.error('After tests error ' + e);
	}
});

async function registerUser(): Promise<UserEntity> {
	const { email } = await registerUserAndReturnUserInfo(app);
	return await app
		.get<DataSource>(BaseType.DATA_SOURCE)
		.getRepository(UserEntity)
		.findOneOrFail({ where: { email: email.toLowerCase() }, relations: { company: true } });
}

async function resetWithTokenOfAge(age: string): Promise<number> {
	const user = await registerUser();
	const dataSource = app.get<DataSource>(BaseType.DATA_SOURCE);
	const { entity, rawToken } = await dataSource
		.getRepository(PasswordResetEntity)
		.extend(userPasswordResetCustomRepositoryExtension)
		.createOrUpdatePasswordResetEntity(user);
	await dataSource.query(
		`UPDATE password_reset SET "createdAt" = CURRENT_TIMESTAMP - CAST($1 AS interval) WHERE id = $2`,
		[age, entity.id],
	);
	const result = await request(app.getHttpServer())
		.post(`/user/password/reset/verify/${rawToken}`)
		.send({ password: NEW_PASSWORD });
	return result.status;
}

test.serial('POST /user/password/reset/request ignores a link base from the caller', async (t) => {
	for (const verificationLinkBase of [
		ALLOWED_BASE,
		'https://app.sitenova.com/any/page',
		'https://app.sitenova.com/ https://evil.example/c',
	]) {
		const user = await registerUser();
		const result = await request(app.getHttpServer())
			.post('/user/password/reset/request/')
			.send({ email: user.email, companyId: user.company.id, verificationLinkBase });

		t.is(result.status, 201);
		const defaultPrefix = `${Constants.APP_DOMAIN_ADDRESS}/external/user/password/reset/verify/`;
		const link = sentLinks.get(user.email);
		t.true(link?.startsWith(defaultPrefix), `unexpected link "${link}"`);
		t.regex(link?.slice(defaultPrefix.length) ?? '', /^[\w-]+$/);
	}
});

test.serial('POST /user/password/reset/request never returns the raw token', async (t) => {
	const user = await registerUser();
	const result = await request(app.getHttpServer())
		.post('/user/password/reset/request/')
		.send({ email: user.email, companyId: user.company.id, suppressEmail: true });

	t.is(result.status, 201);
	t.false('emailPayload' in result.body);
});

test.serial('the public reset routes do not exist in the SaaS mode', async (t) => {
	const user = await registerUser();
	sentLinks.delete(user.email);
	setSaasEnvVariable(true);
	try {
		const requested = await request(app.getHttpServer())
			.post('/user/password/reset/request/')
			.send({ email: user.email, companyId: user.company.id });
		t.is(requested.status, 404);
		t.false(sentLinks.has(user.email));

		const verified = await request(app.getHttpServer())
			.post(`/user/password/reset/verify/${'a'.repeat(40)}`)
			.send({ password: NEW_PASSWORD });
		t.is(verified.status, 404);
	} finally {
		setSaasEnvVariable();
	}
});

test.serial('a reset token works before the lifetime ends', async (t) => {
	t.is(await resetWithTokenOfAge('2 hours 55 minutes'), 201);
});

test.serial('a reset token does not work after the lifetime ends', async (t) => {
	t.is(await resetWithTokenOfAge('3 hours 5 minutes'), 400);
});

test('link base: accepts the page of the flow on a known domain', (t) => {
	t.is(ValidationHelper.resolveEmailVerificationLinkBase(ALLOWED_BASE, RESET_PATH), ALLOWED_BASE);
	t.is(ValidationHelper.resolveEmailVerificationLinkBase(`${ALLOWED_BASE}/`, RESET_PATH), ALLOWED_BASE);
});

test('link base: rejects other hosts, other pages and injected text', (t) => {
	for (const linkBase of [
		undefined,
		null,
		'',
		'not a url',
		`https://evil.example${RESET_PATH}`,
		`ftp://app.sitenova.com${RESET_PATH}`,
		`https://user:pass@app.sitenova.com${RESET_PATH}`,
		`${ALLOWED_BASE}?a=1`,
		`${ALLOWED_BASE}#a`,
		'https://app.sitenova.com/any/page',
		`https://app.sitenova.com${Constants.EMAIL_LINK_PATHS.EMAIL_CHANGE}`,
		'https://app.sitenova.com/ https://evil.example/c',
		'https://app.sitenova.com/\nhttps://evil.example/c',
		`${ALLOWED_BASE} https://evil.example/c`,
	]) {
		t.is(ValidationHelper.resolveEmailVerificationLinkBase(linkBase, RESET_PATH), null, `accepted "${linkBase}"`);
	}
});

test('link base: the result never contains raw input', (t) => {
	for (const linkBase of [
		`${ALLOWED_BASE}?`,
		`${ALLOWED_BASE}#`,
		` ${ALLOWED_BASE}\n`,
		`https:\\\\app.sitenova.com${RESET_PATH}`,
	]) {
		t.is(ValidationHelper.resolveEmailVerificationLinkBase(linkBase, RESET_PATH), ALLOWED_BASE);
	}
});

test.serial('link base: production requires https and the default port', (t) => {
	const nodeEnv = process.env.NODE_ENV;
	process.env.NODE_ENV = 'production';
	try {
		for (const origin of ['http://app.sitenova.com', 'https://app.sitenova.com:8443', 'https://localhost']) {
			t.is(ValidationHelper.resolveEmailVerificationLinkBase(`${origin}${RESET_PATH}`, RESET_PATH), null, origin);
		}
		t.is(ValidationHelper.resolveEmailVerificationLinkBase(ALLOWED_BASE, RESET_PATH), ALLOWED_BASE);
	} finally {
		process.env.NODE_ENV = nodeEnv;
	}
});
