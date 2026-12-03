import { faker } from '@faker-js/faker';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import test from 'ava';
import { ValidationError } from 'class-validator';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { DataSource, Repository } from 'typeorm';
import { ApplicationModule } from '../../../src/app.module.js';
import { BaseType } from '../../../src/common/data-injection.tokens.js';
import { CompanyInfoEntity } from '../../../src/entities/company-info/company-info.entity.js';
import { WinstonLogger } from '../../../src/entities/logging/winston-logger.js';
import { UserEntity } from '../../../src/entities/user/user.entity.js';
import { AllExceptionsFilter } from '../../../src/exceptions/all-exceptions.filter.js';
import { ValidationException } from '../../../src/exceptions/custom-exceptions/validation-exception.js';
import { Messages } from '../../../src/exceptions/text/messages.js';
import { Cacher } from '../../../src/helpers/cache/cacher.js';
import { Constants } from '../../../src/helpers/constants/constants.js';
import { appConfig } from '../../../src/shared/config/app-config.js';
import { DatabaseModule } from '../../../src/shared/database/database.module.js';
import { DatabaseService } from '../../../src/shared/database/database.service.js';
import { TestUtils } from '../../utils/test.utils.js';

// Plan 108: the moderation ban of a company and of its users. The saas owns the operation.
// The saas calls two bridges with the microservice JWT.
//   PUT /saas/company/:companyId/ban
//   PUT /saas/company/:companyId/unban
// The tests prove the two columns, and each place where the core refuses a banned user.

let app: INestApplication;
let _testUtils: TestUtils;

const STRONG_PASSWORD = `#r@dY^e&7R4b5Ib@31iE4xbn`;

function microserviceAuthHeader(): string {
	const token = jwt.sign({ request_id: faker.string.uuid() }, appConfig.auth.microserviceJwtSecret);
	return `Bearer ${token}`;
}

async function registerUser(): Promise<{ userId: string; email: string; companyId: string }> {
	const body = {
		email: `${faker.lorem.word()}_${faker.string.alphanumeric(6)}_${faker.internet.email()}`.toLowerCase(),
		password: STRONG_PASSWORD,
		name: faker.person.firstName(),
		companyId: faker.string.uuid(),
		companyName: faker.company.name(),
		gclidValue: null,
	};
	const result = await request(app.getHttpServer())
		.post('/saas/user/register')
		.set('Authorization', microserviceAuthHeader())
		.set('Content-Type', 'application/json')
		.set('Accept', 'application/json')
		.send(body);
	if (result.status !== 201) {
		throw new Error(`Test user registration failed: ${result.status} ${result.text}`);
	}
	const ro = JSON.parse(result.text);
	return { userId: ro.id, email: ro.email, companyId: body.companyId };
}

function dataSource(): DataSource {
	return app.get<DataSource>(BaseType.DATA_SOURCE);
}

async function activateUser(userId: string): Promise<void> {
	await dataSource().getRepository(UserEntity).update({ id: userId }, { isActive: true });
}

// The session token that the saas signs after a login.
function sessionToken(userId: string, email: string, companyId: string): string {
	const exp = Math.floor(Date.now() / 1000) + 60 * 60;
	return jwt.sign({ id: userId, email, companyId, exp }, appConfig.auth.jwtSecret);
}

async function setBan(companyId: string, action: 'ban' | 'unban', body?: object): Promise<request.Response> {
	return await request(app.getHttpServer())
		.put(`/saas/company/${companyId}/${action}`)
		.set('Authorization', microserviceAuthHeader())
		.set('Content-Type', 'application/json')
		.send(body ?? {});
}

async function validateToken(token: string, allowScopes?: string[]): Promise<request.Response> {
	return await request(app.getHttpServer())
		.post('/saas/user/validate-token')
		.set('Authorization', microserviceAuthHeader())
		.set('Content-Type', 'application/json')
		.send(allowScopes ? { token, allowScopes } : { token });
}

async function login(email: string, companyId: string): Promise<request.Response> {
	return await request(app.getHttpServer())
		.post('/saas/user/login')
		.set('Authorization', microserviceAuthHeader())
		.set('Content-Type', 'application/json')
		.send({ email, password: STRONG_PASSWORD, companyId, request_domain: '127.0.0.1' });
}

async function getMe(token: string): Promise<request.Response> {
	return await request(app.getHttpServer())
		.get('/user')
		.set('Cookie', `${Constants.JWT_COOKIE_KEY_NAME}=${token}`)
		.set('Accept', 'application/json');
}

test.before(async () => {
	const moduleFixture = await Test.createTestingModule({
		imports: [ApplicationModule, DatabaseModule],
		providers: [DatabaseService, TestUtils],
	}).compile();
	app = moduleFixture.createNestApplication();
	_testUtils = moduleFixture.get<TestUtils>(TestUtils);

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

test.serial('the ban stamps the company and each user, and keeps the first timestamp', async (t) => {
	const { userId, email, companyId } = await registerUser();
	const firstBannedAt = '2026-12-01T10:00:00.000Z';

	const banResult = await setBan(companyId, 'ban', { bannedAt: firstBannedAt });
	t.is(banResult.status, 200);
	const banRO = JSON.parse(banResult.text);
	t.is(banRO.companyId, companyId);
	t.is(banRO.changed, true);
	t.is(new Date(banRO.bannedAt).toISOString(), firstBannedAt);
	t.deepEqual(banRO.users, [{ id: userId, email }]);

	const user = await dataSource()
		.getRepository(UserEntity)
		.findOne({ where: { id: userId } });
	const company = await dataSource()
		.getRepository(CompanyInfoEntity)
		.findOne({ where: { id: companyId } });
	t.truthy(user.bannedAt);
	t.truthy(company.bannedAt);
	t.is(user.bannedAt.getTime(), company.bannedAt.getTime());

	// A second ban changes nothing and does not move the timestamp.
	const secondResult = await setBan(companyId, 'ban', { bannedAt: '2026-12-02T10:00:00.000Z' });
	t.is(secondResult.status, 200);
	const secondRO = JSON.parse(secondResult.text);
	t.is(secondRO.changed, false);
	t.is(new Date(secondRO.bannedAt).toISOString(), firstBannedAt);
});

test.serial('a ban without a timestamp uses the current time', async (t) => {
	const { companyId } = await registerUser();
	const before = Date.now();
	const banResult = await setBan(companyId, 'ban');
	t.is(banResult.status, 200);
	const bannedAt = new Date(JSON.parse(banResult.text).bannedAt).getTime();
	t.true(bannedAt >= before - 1000 && bannedAt <= Date.now() + 1000);
});

test.serial('a banned user has no session: token validation, cookie route and login refuse', async (t) => {
	const { userId, email, companyId } = await registerUser();
	await activateUser(userId);
	const token = sessionToken(userId, email, companyId);

	t.is((await validateToken(token)).status, 201);
	t.is((await getMe(token)).status, 200);
	t.is((await login(email, companyId)).status, 201);

	t.is((await setBan(companyId, 'ban')).status, 200);

	const validation = await validateToken(token);
	t.is(validation.status, 401);
	t.is(JSON.parse(validation.text).message, Messages.ACCOUNT_BANNED);

	// The ban has no scope exception, unlike the suspension.
	const scopedToken = jwt.sign(
		{ id: userId, email, exp: Math.floor(Date.now() / 1000) + 3600, scope: ['2fa_enable'] },
		appConfig.auth.jwtSecret,
	);
	t.is((await validateToken(scopedToken, ['2fa_enable'])).status, 401);

	const me = await getMe(token);
	t.is(me.status, 401);
	t.is(JSON.parse(me.text).message, Messages.ACCOUNT_BANNED);

	const loginResult = await login(email, companyId);
	t.is(loginResult.status, 401);
	t.is(JSON.parse(loginResult.text).message, Messages.ACCOUNT_BANNED);
});

test.serial('the unban restores the company, its users and their sessions', async (t) => {
	const { userId, email, companyId } = await registerUser();
	await activateUser(userId);
	const token = sessionToken(userId, email, companyId);
	t.is((await setBan(companyId, 'ban')).status, 200);
	t.is((await validateToken(token)).status, 401);

	const unbanResult = await setBan(companyId, 'unban');
	t.is(unbanResult.status, 200);
	const unbanRO = JSON.parse(unbanResult.text);
	t.is(unbanRO.changed, true);
	t.is(unbanRO.bannedAt, null);
	t.deepEqual(unbanRO.users, [{ id: userId, email }]);

	const user = await dataSource()
		.getRepository(UserEntity)
		.findOne({ where: { id: userId } });
	const company = await dataSource()
		.getRepository(CompanyInfoEntity)
		.findOne({ where: { id: companyId } });
	t.is(user.bannedAt, null);
	t.is(company.bannedAt, null);

	t.is((await validateToken(token)).status, 201);
	t.is((await getMe(token)).status, 200);
	t.is((await login(email, companyId)).status, 201);

	// A second unban changes nothing.
	const secondRO = JSON.parse((await setBan(companyId, 'unban')).text);
	t.is(secondRO.changed, false);
});

test.serial('a retry stamps a user row that an earlier call left without a ban', async (t) => {
	const { userId, companyId } = await registerUser();
	t.is((await setBan(companyId, 'ban', { bannedAt: '2026-12-01T10:00:00.000Z' })).status, 200);
	// The state after a call that wrote the company row and then failed.
	await dataSource().getRepository(UserEntity).update({ id: userId }, { bannedAt: null });

	const retryRO = JSON.parse((await setBan(companyId, 'ban')).text);
	t.is(retryRO.changed, true);
	const user = await dataSource()
		.getRepository(UserEntity)
		.findOne({ where: { id: userId } });
	t.is(user.bannedAt.toISOString(), new Date(retryRO.bannedAt).toISOString());
});

test.serial('the ban of one company does not touch another company', async (t) => {
	const banned = await registerUser();
	const other = await registerUser();
	t.is((await setBan(banned.companyId, 'ban')).status, 200);

	const otherToken = sessionToken(other.userId, other.email, other.companyId);
	t.is((await validateToken(otherToken)).status, 201);
	const otherUser = await dataSource()
		.getRepository(UserEntity)
		.findOne({ where: { id: other.userId } });
	t.is(otherUser.bannedAt, null);
});

test.serial('the site runtime refuses a connection of a banned company', async (t) => {
	const { companyId } = await registerUser();
	const connectionId = faker.string.uuid();
	await dataSource().query(`INSERT INTO "connection" ("id", "companyId") VALUES ($1, $2)`, [connectionId, companyId]);

	const credentialsPath = `/internal/sitenova/connection/${connectionId}`;
	const beforeBan = await request(app.getHttpServer())
		.get(credentialsPath)
		.set('Authorization', microserviceAuthHeader());
	t.not(beforeBan.status, 403);

	t.is((await setBan(companyId, 'ban')).status, 200);

	const credentials = await request(app.getHttpServer())
		.get(credentialsPath)
		.set('Authorization', microserviceAuthHeader());
	t.is(credentials.status, 403);
	t.is(JSON.parse(credentials.text).message, Messages.COMPANY_BANNED);

	// The public data API of the core has the same refusal, before its own guards.
	const rows = await request(app.getHttpServer())
		.post(`/sitenova/${connectionId}/data/rows`)
		.set('Content-Type', 'application/json')
		.send({ tableName: 'users' });
	t.is(rows.status, 403);
	t.is(JSON.parse(rows.text).message, Messages.COMPANY_BANNED);

	const register = await request(app.getHttpServer())
		.post(`/sitenova/${connectionId}/auth/register`)
		.set('Content-Type', 'application/json')
		.send({ tableName: 'users', email: 'visitor@example.com', password: STRONG_PASSWORD });
	t.is(register.status, 403);
});

test.serial('a banned company gets no new member from an earlier invitation', async (t) => {
	const { userId, companyId } = await registerUser();
	const invitedEmail = `invited_${faker.string.alphanumeric(8)}@example.com`.toLowerCase();
	const invitation = await request(app.getHttpServer())
		.post(`/saas/company/${companyId}/invite`)
		.set('Authorization', microserviceAuthHeader())
		.set('Content-Type', 'application/json')
		.send({
			inviterId: userId,
			email: invitedEmail,
			role: 'USER',
			inviteLinkBase: `https://app.sitenova.com/invite/${companyId}`,
		});
	t.is(invitation.status, 201);
	const { verificationString } = JSON.parse(invitation.text);

	const accept = async (): Promise<request.Response> =>
		await request(app.getHttpServer())
			.post(`/saas/company/invite/verify/${verificationString}`)
			.set('Authorization', microserviceAuthHeader())
			.set('Content-Type', 'application/json')
			.send({ password: STRONG_PASSWORD, userName: 'Invited User' });

	t.is((await setBan(companyId, 'ban')).status, 200);
	const refused = await accept();
	t.is(refused.status, 403);
	t.is(JSON.parse(refused.text).message, Messages.COMPANY_BANNED);
	const invitedUsers = await dataSource()
		.getRepository(UserEntity)
		.find({ where: { email: invitedEmail } });
	t.is(invitedUsers.length, 0);

	t.is((await setBan(companyId, 'unban')).status, 200);
	t.is((await accept()).status, 201);
});

// The ban arrives after the first check of the acceptance and before the save of the member. The
// ban statement for the user rows then does not see the new member. The second check of the
// acceptance must stamp the member and refuse the session.
test.serial('a ban that arrives during an invitation acceptance still stamps the new member', async (t) => {
	const { userId, companyId } = await registerUser();
	const invitedEmail = `raced_${faker.string.alphanumeric(8)}@example.com`.toLowerCase();
	const invitation = await request(app.getHttpServer())
		.post(`/saas/company/${companyId}/invite`)
		.set('Authorization', microserviceAuthHeader())
		.set('Content-Type', 'application/json')
		.send({
			inviterId: userId,
			email: invitedEmail,
			role: 'USER',
			inviteLinkBase: `https://app.sitenova.com/invite/${companyId}`,
		});
	t.is(invitation.status, 201);
	const { verificationString } = JSON.parse(invitation.text);

	const originalSave = Repository.prototype.save;
	let banned = false;
	Repository.prototype.save = async function (this: Repository<never>, ...args: unknown[]) {
		const entity = args[0] as { email?: string } | undefined;
		if (!banned && entity?.email === invitedEmail) {
			banned = true;
			const ban = await setBan(companyId, 'ban');
			t.is(ban.status, 200);
		}
		return await (originalSave as (...a: unknown[]) => Promise<unknown>).apply(this, args);
	} as never;
	let accepted: request.Response;
	try {
		accepted = await request(app.getHttpServer())
			.post(`/saas/company/invite/verify/${verificationString}`)
			.set('Authorization', microserviceAuthHeader())
			.set('Content-Type', 'application/json')
			.send({ password: STRONG_PASSWORD, userName: 'Raced User' });
	} finally {
		Repository.prototype.save = originalSave;
	}
	t.true(banned, 'the ban ran between the check and the save');
	t.is(accepted.status, 403);
	t.is(JSON.parse(accepted.text).message, Messages.COMPANY_BANNED);

	const members = await dataSource()
		.getRepository(UserEntity)
		.find({ where: { email: invitedEmail } });
	for (const member of members) {
		t.truthy(member.bannedAt, 'no member of the banned company stays without the stamp');
	}
	const unstamped = await dataSource().query(
		'SELECT count(*)::int AS n FROM "user" WHERE "companyId" = $1 AND "bannedAt" IS NULL',
		[companyId],
	);
	t.is(unstamped[0].n, 0);
});

test.serial('a registration with the id of a banned company is refused and leaves no user row', async (t) => {
	const { companyId } = await registerUser();
	t.is((await setBan(companyId, 'ban')).status, 200);
	const email = `late_${faker.string.alphanumeric(8)}@example.com`.toLowerCase();
	const result = await request(app.getHttpServer())
		.post('/saas/user/register')
		.set('Authorization', microserviceAuthHeader())
		.set('Content-Type', 'application/json')
		.send({ email, password: STRONG_PASSWORD, name: 'Late', companyId, companyName: 'x', gclidValue: null });
	t.is(result.status, 403);
	t.is(JSON.parse(result.text).message, Messages.COMPANY_BANNED);
	const rows = await dataSource().getRepository(UserEntity).find({ where: { email } });
	t.is(rows.length, 0);
});

test.serial('an unknown company answers 404, and a bad id answers 400', async (t) => {
	t.is((await setBan(faker.string.uuid(), 'ban')).status, 404);
	t.is((await setBan(faker.string.uuid(), 'unban')).status, 404);
	t.is((await setBan('not-a-uuid', 'ban')).status, 400);
});

test.serial('the ban routes need the microservice token', async (t) => {
	const { companyId } = await registerUser();
	const result = await request(app.getHttpServer())
		.put(`/saas/company/${companyId}/ban`)
		.set('Content-Type', 'application/json')
		.send({});
	t.is(result.status, 401);
});
