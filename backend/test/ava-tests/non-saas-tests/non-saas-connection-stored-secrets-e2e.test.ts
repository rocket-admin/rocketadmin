import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import test from 'ava';
import { ValidationError } from 'class-validator';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { ApplicationModule } from '../../../src/app.module.js';
import { ValidationException } from '../../../src/exceptions/custom-exceptions/validation-exception.js';
import { Messages } from '../../../src/exceptions/text/messages.js';
import { Cacher } from '../../../src/helpers/cache/cacher.js';
import { DatabaseModule } from '../../../src/shared/database/database.module.js';
import { DatabaseService } from '../../../src/shared/database/database.service.js';
import { MockFactory } from '../../mock.factory.js';
import {
	createInitialTestUser,
	registerUserAndReturnUserInfo,
} from '../../utils/register-user-and-return-user-info.js';
import { setSaasEnvVariable } from '../../utils/set-saas-env-variable.js';
import { createConnectionsAndInviteNewUserInNewGroupWithGroupPermissions } from '../../utils/user-with-different-permissions-utils.js';

// Regression tests for GHSA-p6hp-q8fv-892f. The server must use the stored secrets of a connection only for
// the stored target, and only for a user who can edit the connection.

const mockFactory = new MockFactory();
let app: INestApplication;

const ATTACKER_SSH = {
	ssh: true,
	sshHost: 'attacker-ssh.example.com',
	sshPort: 2222,
	sshUsername: 'attacker',
};

test.before(async () => {
	setSaasEnvVariable();
	const moduleFixture = await Test.createTestingModule({
		imports: [ApplicationModule, DatabaseModule],
		providers: [DatabaseService],
	}).compile();

	app = moduleFixture.createNestApplication() as any;
	app.use(cookieParser());
	app.useGlobalPipes(
		new ValidationPipe({
			exceptionFactory(validationErrors: ValidationError[] = []) {
				return new ValidationException(validationErrors);
			},
		}),
	);
	await app.init();
	await createInitialTestUser(app);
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

async function createPostgresConnection(token: string, masterPwd?: string): Promise<{ id: string; dto: any }> {
	const dto = mockFactory.generateConnectionToTestPostgresDBInDocker();
	if (masterPwd) {
		dto.masterEncryption = true;
	}
	const req = request(app.getHttpServer())
		.post('/connection')
		.send(dto)
		.set('Cookie', token)
		.set('Content-Type', 'application/json')
		.set('Accept', 'application/json');
	if (masterPwd) {
		req.set('masterpwd', masterPwd);
	}
	const response = await req;
	if (response.status !== 201) {
		throw new Error(`Connection was not created: ${response.text}`);
	}
	return { id: JSON.parse(response.text).id, dto };
}

function testConnection(token: string, body: Record<string, unknown>, query = '') {
	return request(app.getHttpServer())
		.post(`/connection/test/${query}`)
		.send(body)
		.set('Cookie', token)
		.set('Content-Type', 'application/json')
		.set('Accept', 'application/json');
}

function withoutPassword(dto: Record<string, unknown>): Record<string, unknown> {
	const copy = { ...dto };
	delete copy.password;
	return copy;
}

let currentTest = 'POST /connection/test/?connectionId';

test.serial(`${currentTest} rejects a user of a different company`, async (t) => {
	const owner = await registerUserAndReturnUserInfo(app);
	const stranger = await registerUserAndReturnUserInfo(app);
	const { id, dto } = await createPostgresConnection(owner.token);

	const sameTarget = await testConnection(stranger.token, withoutPassword(dto), `?connectionId=${id}`);
	t.is(sameTarget.status, 403);
	t.is(JSON.parse(sameTarget.text).message, Messages.DONT_HAVE_PERMISSIONS);

	const ownSshServer = await testConnection(
		stranger.token,
		{ ...withoutPassword(dto), ...ATTACKER_SSH, privateSSHKey: 'key' },
		`?connectionId=${id}`,
	);
	t.is(ownSshServer.status, 403);

	const redisUrlHost = await testConnection(
		stranger.token,
		{ ...withoutPassword(dto), host: 'redis://a', ...ATTACKER_SSH, privateSSHKey: 'key' },
		`?connectionId=${id}`,
	);
	t.is(redisUrlHost.status, 403);
});

test.serial(`${currentTest} rejects a member of a group with read-only access to the connection`, async (t) => {
	const testData = await createConnectionsAndInviteNewUserInNewGroupWithGroupPermissions(app);
	const dto = mockFactory.generateConnectionToTestPostgresDBInDocker();

	const response = await testConnection(
		testData.users.simpleUserToken,
		withoutPassword(dto),
		`?connectionId=${testData.connections.firstId}`,
	);
	t.is(response.status, 403);

	const adminResponse = await testConnection(
		testData.users.adminUserToken,
		withoutPassword(dto),
		`?connectionId=${testData.connections.firstId}`,
	);
	t.is(adminResponse.status, 201);
	t.is(JSON.parse(adminResponse.text).result, true);
});

test.serial(`${currentTest} gives the same answer for an id that does not exist`, async (t) => {
	const user = await registerUserAndReturnUserInfo(app);
	const dto = mockFactory.generateConnectionToTestPostgresDBInDocker();
	const response = await testConnection(user.token, dto, '?connectionId=aaaaaaaa');
	t.is(response.status, 403);
});

test.serial(`${currentTest} rejects an id that is not a valid id string`, async (t) => {
	const user = await registerUserAndReturnUserInfo(app);
	const dto = mockFactory.generateConnectionToTestPostgresDBInDocker();

	const notAnId = await testConnection(user.token, dto, '?connectionId=not-a-valid-connection-id');
	t.is(notAnId.status, 400);

	const arrayId = await testConnection(user.token, dto, '?connectionId=aaaaaaaa&connectionId=bbbbbbbb');
	t.is(arrayId.status, 400);
});

test.serial(`${currentTest} lets the owner test the stored target without the password`, async (t) => {
	const owner = await registerUserAndReturnUserInfo(app);
	const { id, dto } = await createPostgresConnection(owner.token);

	const response = await testConnection(
		owner.token,
		{ ...withoutPassword(dto), title: 'New title' },
		`?connectionId=${id}`,
	);
	t.is(response.status, 201);
	const responseBody = JSON.parse(response.text);
	t.is(responseBody.result, true);
	t.is(responseBody.message, 'Successfully connected');
});

test.serial(`${currentTest} needs the password again for a new SSH server`, async (t) => {
	const owner = await registerUserAndReturnUserInfo(app);
	const { id, dto } = await createPostgresConnection(owner.token);

	const response = await testConnection(
		owner.token,
		{ ...withoutPassword(dto), ...ATTACKER_SSH, privateSSHKey: 'key' },
		`?connectionId=${id}`,
	);
	t.is(response.status, 201);
	const responseBody = JSON.parse(response.text);
	t.is(responseBody.result, false);
	t.is(responseBody.message, Messages.PASSWORD_MISSING);
});

test.serial(`${currentTest} does not use the stored SSH key when the request has none`, async (t) => {
	const owner = await registerUserAndReturnUserInfo(app);
	const { id, dto } = await createPostgresConnection(owner.token);

	// The request validation needs an SSH key in each request that has `ssh` on.
	const response = await testConnection(owner.token, { ...dto, ...ATTACKER_SSH }, `?connectionId=${id}`);
	t.is(response.status, 400);
	t.true(JSON.parse(response.text).message.includes('SSH private key is required'));
});

test.serial(`${currentTest} does not accept a Redis URL host for a type that is not Redis`, async (t) => {
	const owner = await registerUserAndReturnUserInfo(app);
	const { id, dto } = await createPostgresConnection(owner.token);

	const response = await testConnection(
		owner.token,
		{ ...withoutPassword(dto), host: 'redis://a', ...ATTACKER_SSH, privateSSHKey: 'key' },
		`?connectionId=${id}`,
	);
	t.is(response.status, 201);
	const responseBody = JSON.parse(response.text);
	t.is(responseBody.result, false);
	t.is(responseBody.message, Messages.PASSWORD_MISSING);
});

test.serial(`${currentTest} needs the password again for a new type or a new authSource`, async (t) => {
	const owner = await registerUserAndReturnUserInfo(app);
	const { id, dto } = await createPostgresConnection(owner.token);
	const injectedAuthSource = '$external&authMechanism=PLAIN&proxyHost=attacker.example&proxyPort=1080';

	const newType = await testConnection(
		owner.token,
		{ ...withoutPassword(dto), type: 'mongodb', authSource: injectedAuthSource },
		`?connectionId=${id}`,
	);
	t.is(newType.status, 201);
	t.is(JSON.parse(newType.text).message, Messages.PASSWORD_MISSING);

	const newAuthSource = await testConnection(
		owner.token,
		{ ...withoutPassword(dto), authSource: injectedAuthSource },
		`?connectionId=${id}`,
	);
	t.is(JSON.parse(newAuthSource.text).message, Messages.PASSWORD_MISSING);

	const update = await request(app.getHttpServer())
		.put(`/connection/${id}`)
		.send({ ...withoutPassword(dto), type: 'mongodb', authSource: injectedAuthSource })
		.set('Cookie', owner.token)
		.set('Content-Type', 'application/json')
		.set('Accept', 'application/json');
	t.is(update.status, 400);
	t.is(JSON.parse(update.text).message, Messages.PASSWORD_MISSING);
});

currentTest = 'POST /connection/test/';

test.serial(`${currentTest} needs a password for a Redis URL host when the type is not Redis`, async (t) => {
	const user = await registerUserAndReturnUserInfo(app);
	const dto = mockFactory.generateConnectionToTestPostgresDBInDocker();

	const response = await testConnection(user.token, { ...withoutPassword(dto), host: 'redis://a' });
	t.is(response.status, 201);
	const responseBody = JSON.parse(response.text);
	t.is(responseBody.result, false);
	t.is(responseBody.message, Messages.PASSWORD_MISSING);
});

currentTest = 'PUT /connection/:connectionId';

test.serial(`${currentTest} needs the password and an SSH key for a new SSH server`, async (t) => {
	const owner = await registerUserAndReturnUserInfo(app);
	const { id, dto } = await createPostgresConnection(owner.token);

	const update = (body: Record<string, unknown>) =>
		request(app.getHttpServer())
			.put(`/connection/${id}`)
			.send(body)
			.set('Cookie', owner.token)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');

	const noPassword = await update({ ...withoutPassword(dto), ...ATTACKER_SSH, privateSSHKey: 'key' });
	t.is(noPassword.status, 400);
	t.is(JSON.parse(noPassword.text).message, Messages.PASSWORD_MISSING);

	const noSshKey = await update({ ...dto, ...ATTACKER_SSH });
	t.is(noSshKey.status, 400);
	t.true(JSON.parse(noSshKey.text).message.includes('SSH private key is required'));

	const sameTarget = await update({ ...withoutPassword(dto), title: 'New title' });
	t.is(sameTarget.status, 200);
});

currentTest = 'GET /connection/masterpwd/verify/:connectionId';

test.serial(`${currentTest} answers only a member of a group of the connection`, async (t) => {
	const owner = await registerUserAndReturnUserInfo(app);
	const stranger = await registerUserAndReturnUserInfo(app);
	const { id } = await createPostgresConnection(owner.token, 'ahalaimahalai');

	const verify = (token: string, connectionId: string) =>
		request(app.getHttpServer())
			.get(`/connection/masterpwd/verify/${connectionId}`)
			.set('masterpwd', 'ahalaimahalai')
			.set('Cookie', token)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');

	const strangerResponse = await verify(stranger.token, id);
	t.is(strangerResponse.status, 403);

	const unknownIdResponse = await verify(stranger.token, 'aaaaaaaa');
	t.is(unknownIdResponse.status, 403);

	const ownerResponse = await verify(owner.token, id);
	t.is(ownerResponse.status, 200);
	t.is(JSON.parse(ownerResponse.text).isValid, true);
});
