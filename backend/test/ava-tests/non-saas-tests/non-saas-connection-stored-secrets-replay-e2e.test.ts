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

// Replay of the proof of GHSA-p6hp-q8fv-892f. An SSH server of the caller stands in this process.
// It accepts each login, answers the forwarded connection itself and records each byte that it gets.
// The stored password of the connection must not come to it.

const OWN_PASSWORD = 'own-password-of-the-caller';

const mockFactory = new MockFactory();
let app: INestApplication;
let sshServer: any;
let sshPort: number;
let callerPrivateKey: string;
const sshClients: Array<any> = [];

let forwardCount = 0;
let receivedPasswords: Array<string> = [];
let receivedText = '';

function resetRecords(): void {
	forwardCount = 0;
	receivedPasswords = [];
	receivedText = '';
}

// PostgreSQL: the first message is the start-up message. The answer asks for the password in clear text.
// The password comes in a message of type `p`.
function answerAsPostgres(stream: any, chunk: Buffer, state: { askedPassword: boolean }): void {
	if (!state.askedPassword) {
		state.askedPassword = true;
		const askClearTextPassword = Buffer.alloc(9);
		askClearTextPassword.write('R', 0);
		askClearTextPassword.writeInt32BE(8, 1);
		askClearTextPassword.writeInt32BE(3, 5);
		stream.write(askClearTextPassword);
		return;
	}
	if (chunk[0] === 'p'.charCodeAt(0)) {
		receivedPasswords.push(chunk.subarray(5, chunk.length - 1).toString('utf8'));
	}
	stream.end();
}

// Redis: each command is an array that starts with `*`. `+OK` is a sufficient answer for the commands of
// the handshake.
function answerAsRedis(stream: any, chunk: Buffer): void {
	const commandCount = chunk
		.toString('utf8')
		.split('\r\n')
		.filter((line) => line.startsWith('*')).length;
	stream.write('+OK\r\n'.repeat(Math.max(commandCount, 1)));
}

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

	// `ssh2` has no type declarations in this package. The shared code brings the module.
	const ssh2ModuleName = 'ssh2';
	const { default: ssh2 } = (await import(ssh2ModuleName)) as any;
	callerPrivateKey = ssh2.utils.generateKeyPairSync('ed25519').private;
	const hostKey = ssh2.utils.generateKeyPairSync('ed25519').private;

	sshServer = new ssh2.Server({ hostKeys: [hostKey] }, (client: any) => {
		sshClients.push(client);
		client.on('authentication', (ctx: any) => ctx.accept());
		client.on('error', () => undefined);
		client.on('ready', () => {
			client.on('tcpip', (accept: () => any) => {
				forwardCount++;
				const stream = accept();
				const state = { askedPassword: false };
				stream.on('error', () => undefined);
				stream.on('data', (chunk: Buffer) => {
					receivedText += chunk.toString('latin1');
					if (chunk[0] === '*'.charCodeAt(0)) {
						answerAsRedis(stream, chunk);
					} else {
						answerAsPostgres(stream, chunk, state);
					}
				});
			});
		});
	});
	await new Promise<void>((resolve) => sshServer.listen(0, '127.0.0.1', () => resolve()));
	sshPort = sshServer.address().port;
});

test.after.always(async () => {
	try {
		for (const client of sshClients) {
			client.end();
		}
		sshServer?.close();
		await Cacher.clearAllCache();
		await app.close();
	} catch (e) {
		console.error('After tests error ' + e);
	}
});

function callerSshServer(): Record<string, unknown> {
	return { ssh: true, sshHost: '127.0.0.1', sshPort: sshPort, sshUsername: 'caller', privateSSHKey: callerPrivateKey };
}

async function createPostgresConnection(token: string): Promise<{ id: string; dto: any }> {
	const dto = mockFactory.generateConnectionToTestPostgresDBInDocker();
	const response = await request(app.getHttpServer())
		.post('/connection')
		.send(dto)
		.set('Cookie', token)
		.set('Content-Type', 'application/json')
		.set('Accept', 'application/json');
	if (response.status !== 201) {
		throw new Error(`Connection was not created: ${response.text}`);
	}
	return { id: JSON.parse(response.text).id, dto };
}

function testConnection(token: string, connectionId: string, body: Record<string, unknown>) {
	return request(app.getHttpServer())
		.post(`/connection/test/?connectionId=${connectionId}`)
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

const currentTest = 'POST /connection/test/?connectionId with the SSH server of the caller';

test.serial(`${currentTest}: control, the server gets the password that the caller sends`, async (t) => {
	resetRecords();
	const owner = await registerUserAndReturnUserInfo(app);
	const { id, dto } = await createPostgresConnection(owner.token);

	const response = await testConnection(owner.token, id, {
		...dto,
		username: 'control_user',
		password: OWN_PASSWORD,
		...callerSshServer(),
	});
	t.is(response.status, 201);
	t.is(JSON.parse(response.text).result, false);
	t.is(forwardCount, 1);
	t.deepEqual(receivedPasswords, [OWN_PASSWORD]);
});

test.serial(`${currentTest}: a user without edit permission gets 403 and the server gets nothing`, async (t) => {
	resetRecords();
	const owner = await registerUserAndReturnUserInfo(app);
	const stranger = await registerUserAndReturnUserInfo(app);
	const { id, dto } = await createPostgresConnection(owner.token);

	// Report cases 6 and 7: the real host and port.
	const realHost = await testConnection(stranger.token, id, {
		...withoutPassword(dto),
		username: 'stranger_user_1',
		...callerSshServer(),
	});
	t.is(realHost.status, 403);

	// Report cases 4 and 5: a Redis URL in place of the host.
	const redisUrlHost = await testConnection(stranger.token, id, {
		...withoutPassword(dto),
		host: 'redis://b',
		username: 'stranger_user_2',
		...callerSshServer(),
	});
	t.is(redisUrlHost.status, 403);

	t.is(forwardCount, 0);
	t.deepEqual(receivedPasswords, []);
});

test.serial(`${currentTest}: the owner without the password gets no connection to the server`, async (t) => {
	resetRecords();
	const owner = await registerUserAndReturnUserInfo(app);
	const { id, dto } = await createPostgresConnection(owner.token);

	const realHost = await testConnection(owner.token, id, {
		...withoutPassword(dto),
		username: 'owner_user_1',
		...callerSshServer(),
	});
	t.is(JSON.parse(realHost.text).message, Messages.PASSWORD_MISSING);

	const redisUrlHost = await testConnection(owner.token, id, {
		...withoutPassword(dto),
		host: 'redis://b',
		username: 'owner_user_2',
		...callerSshServer(),
	});
	t.is(JSON.parse(redisUrlHost.text).message, Messages.PASSWORD_MISSING);

	t.is(forwardCount, 0);
	t.deepEqual(receivedPasswords, []);
});

test.serial(`${currentTest}: the Redis type with a Redis URL does not send the stored password`, async (t) => {
	resetRecords();
	const owner = await registerUserAndReturnUserInfo(app);
	const { id, dto } = await createPostgresConnection(owner.token);

	const response = await testConnection(owner.token, id, {
		...withoutPassword(dto),
		type: 'redis',
		host: 'redis://b',
		port: 6379,
		username: 'owner_user_3',
		ssl: false,
		...callerSshServer(),
	});
	t.is(response.status, 201);

	// The server got the Redis handshake, so the connection came. No command has the stored password.
	t.is(forwardCount, 1);
	t.true(receivedText.length > 0);
	t.false(receivedText.toUpperCase().includes('AUTH'));
	t.false(receivedText.includes(`\r\n${dto.password}\r\n`));
});
