/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable security/detect-object-injection */
import { faker } from '@faker-js/faker';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import test from 'ava';
import { ValidationError } from 'class-validator';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import nock from 'nock';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { ApplicationModule } from '../../../src/app.module.js';
import { BaseType } from '../../../src/common/data-injection.tokens.js';
import { WinstonLogger } from '../../../src/entities/logging/winston-logger.js';
import { UserSecretEntity } from '../../../src/entities/user-secret/user-secret.entity.js';
import { TableActionEventEnum } from '../../../src/enums/table-action-event-enum.js';
import { TableActionMethodEnum } from '../../../src/enums/table-action-method-enum.js';
import { TableActionTypeEnum } from '../../../src/enums/table-action-type.enum.js';
import { AllExceptionsFilter } from '../../../src/exceptions/all-exceptions.filter.js';
import { ValidationException } from '../../../src/exceptions/custom-exceptions/validation-exception.js';
import { Cacher } from '../../../src/helpers/cache/cacher.js';
import { publicCrudCorsMiddleware } from '../../../src/middlewares/public-crud-cors.middleware.js';
import { appConfig } from '../../../src/shared/config/app-config.js';
import { DatabaseModule } from '../../../src/shared/database/database.module.js';
import { DatabaseService } from '../../../src/shared/database/database.service.js';
import { MockFactory } from '../../mock.factory.js';
import { createTestTable } from '../../utils/create-test-table.js';
import { dropTestTables } from '../../utils/drop-test-tables.js';
import { getTestData } from '../../utils/get-test-data.js';
import {
	createInitialTestUser,
	registerUserAndReturnUserInfo,
} from '../../utils/register-user-and-return-user-info.js';
import { setSaasEnvVariable } from '../../utils/set-saas-env-variable.js';
import { TestUtils } from '../../utils/test.utils.js';

const mockFactory = new MockFactory();
let app: INestApplication;
let _testUtils: TestUtils;
const testTables: Array<string> = [];
let currentTest;

// Microservice JWT (request_id claim) for the internal raw-query controller.
function microserviceAuthHeader(): string {
	const secret = appConfig.auth.microserviceJwtSecret as string;
	return `Bearer ${jwt.sign({ request_id: faker.string.uuid() }, secret, { expiresIn: '1h' })}`;
}

// The connection owner's user id is the `id` claim of the cookie token from registerUserAndReturnUserInfo.
function userIdFromCookieToken(cookieToken: string): string {
	const decoded = jwt.decode(cookieToken.split('=')[1]) as { id: string };
	return decoded.id;
}

test.before(async () => {
	setSaasEnvVariable();
	const moduleFixture = await Test.createTestingModule({
		imports: [ApplicationModule, DatabaseModule],
		providers: [DatabaseService, TestUtils],
	}).compile();
	app = moduleFixture.createNestApplication();
	_testUtils = moduleFixture.get<TestUtils>(TestUtils);

	app.use(cookieParser());
	app.use(publicCrudCorsMiddleware);
	app.useGlobalFilters(new AllExceptionsFilter(app.get(WinstonLogger)));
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
		const connectionToTestDB = getTestData(mockFactory).connectionToMySQL;
		await dropTestTables(testTables, connectionToTestDB);
		await Cacher.clearAllCache();
		await app.close();
	} catch (e) {
		console.error('After tests error ' + e);
	}
});

async function createConnectionAndTable(): Promise<{
	token: string;
	userId: string;
	connectionId: string;
	testTableName: string;
	testTableColumnName: string;
	testTableSecondColumnName: string;
}> {
	const connectionToTestDB = getTestData(mockFactory).connectionToMySQL;
	const token = (await registerUserAndReturnUserInfo(app)).token;
	const userId = userIdFromCookieToken(token);
	const { testTableName, testTableColumnName, testTableSecondColumnName } = await createTestTable(connectionToTestDB);
	testTables.push(testTableName);

	const createConnectionResponse = await request(app.getHttpServer())
		.post('/connection')
		.send(connectionToTestDB)
		.set('Cookie', token)
		.set('Content-Type', 'application/json')
		.set('Accept', 'application/json');

	return {
		token,
		userId,
		connectionId: JSON.parse(createConnectionResponse.text).id,
		testTableName,
		testTableColumnName,
		testTableSecondColumnName,
	};
}

currentTest = 'POST /internal/sitenova/raw-query/:connectionId (internal, microservice JWT)';

test.serial(
	`${currentTest} executes write-capable DDL/DML and rejects calls without the microservice JWT`,
	async (t) => {
		const { userId, connectionId } = await createConnectionAndTable();

		const newTableName = `sitenova_raw_${faker.string.alpha({ length: 10, casing: 'lower' })}`;
		testTables.push(newTableName);
		const insertedName = faker.person.firstName();

		const createTableResponse = await request(app.getHttpServer())
			.post(`/internal/sitenova/raw-query/${connectionId}`)
			.send({ userId, query: `CREATE TABLE ${newTableName} (id INT PRIMARY KEY, name VARCHAR(255))` })
			.set('Authorization', microserviceAuthHeader())
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		t.is(createTableResponse.status, 201);

		const insertResponse = await request(app.getHttpServer())
			.post(`/internal/sitenova/raw-query/${connectionId}`)
			.send({ userId, query: `INSERT INTO ${newTableName} (id, name) VALUES (1, '${insertedName}')` })
			.set('Authorization', microserviceAuthHeader())
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		t.is(insertResponse.status, 201);

		const selectResponse = await request(app.getHttpServer())
			.post(`/internal/sitenova/raw-query/${connectionId}`)
			.send({ userId, query: `SELECT id, name FROM ${newTableName}` })
			.set('Authorization', microserviceAuthHeader())
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		t.is(selectResponse.status, 201);
		t.true(JSON.stringify(JSON.parse(selectResponse.text).result).includes(insertedName));

		const noTokenResponse = await request(app.getHttpServer())
			.post(`/internal/sitenova/raw-query/${connectionId}`)
			.send({ userId, query: 'SELECT 1' })
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		t.is(noTokenResponse.status, 401);
	},
);

currentTest = 'POST /sitenova/:connectionId/* (removed public site API)';

test.serial(`${currentTest} has no route on the core (404)`, async (t) => {
	const { connectionId, testTableName } = await createConnectionAndTable();
	for (const route of [
		'auth/register',
		'auth/login',
		'data/rows',
		'data/read',
		'data/create',
		'data/update',
		'data/delete',
	]) {
		const response = await request(app.getHttpServer())
			.post(`/sitenova/${connectionId}/${route}`)
			.send({ tableName: testTableName, email: 'visitor@example.com', password: 'secret123' })
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		t.is(response.status, 404, route);
	}
});

// --- plan 37: universal-backend → core row-event bridge -------------------------------------------

currentTest = 'POST /internal/sitenova/row-event/:connectionId (internal, microservice JWT)';

async function createAddRowRule(
	connectionId: string,
	token: string,
	tableName: string,
	fakeUrl: string,
): Promise<void> {
	const createRuleResponse = await request(app.getHttpServer())
		.post(`/action/rule/${connectionId}`)
		.send({
			title: 'Notify on new rows',
			table_name: tableName,
			events: [
				{
					type: TableActionTypeEnum.single,
					event: TableActionEventEnum.ADD_ROW,
					title: 'New row',
					icon: null,
					require_confirmation: false,
				},
			],
			table_actions: [
				{ url: fakeUrl, method: TableActionMethodEnum.URL, slack_url: undefined, emails: [] },
				{ url: undefined, method: TableActionMethodEnum.SLACK, slack_url: fakeUrl, emails: undefined },
			],
		})
		.set('Cookie', token)
		.set('Content-Type', 'application/json')
		.set('Accept', 'application/json');
	if (createRuleResponse.status !== 201) {
		throw new Error(`Failed to create action rule: ${createRuleResponse.status} ${createRuleResponse.text}`);
	}
}

test.serial(`${currentTest} answers actionsMatched 0 when the owner configured no table actions`, async (t) => {
	const { connectionId, testTableName } = await createConnectionAndTable();

	const response = await request(app.getHttpServer())
		.post(`/internal/sitenova/row-event/${connectionId}`)
		.send({ tableName: testTableName, event: 'ADD_ROW', primaryKeys: [{ id: 1 }], visitor: { uid: '7' } })
		.set('Authorization', microserviceAuthHeader())
		.set('Content-Type', 'application/json')
		.set('Accept', 'application/json');

	t.is(response.status, 200);
	t.deepEqual(JSON.parse(response.text), { actionsMatched: 0, activationResults: [] });
});

test.serial(`${currentTest} runs the URL and Slack actions configured for the event, as a site visitor`, async (t) => {
	const { connectionId, token, testTableName } = await createConnectionAndTable();
	const fakeUrl = 'http://www.example.com';
	await createAddRowRule(connectionId, token, testTableName, fakeUrl);

	const receivedBodies: Array<Record<string, any>> = [];
	const scope = nock(fakeUrl)
		.post('/')
		.times(2)
		.reply(201, async (request) => {
			const requestBody = await request.json();
			receivedBodies.push(requestBody as Record<string, any>);
			return { status: 201, message: 'Table action was triggered' };
		});

	const response = await request(app.getHttpServer())
		.post(`/internal/sitenova/row-event/${connectionId}`)
		.send({
			tableName: testTableName,
			event: 'ADD_ROW',
			primaryKeys: [{ id: 1, not_a_key: 'ignored' }],
			visitor: { uid: '7', email: 'visitor@site.io' },
		})
		.set('Authorization', microserviceAuthHeader())
		.set('Content-Type', 'application/json')
		.set('Accept', 'application/json');

	t.is(response.status, 200);
	const ro = JSON.parse(response.text);
	t.is(ro.actionsMatched, 2);
	t.is(ro.activationResults.length, 2);
	t.true(ro.activationResults.every((result: { result: string }) => result.result === 'successfully'));

	t.is(receivedBodies.length, 2);
	const urlActionBody = receivedBodies.find((body) => Object.hasOwn(body, '$$_triggeredBy'));
	t.truthy(urlActionBody);
	// A visitor is never reported as a RocketAdmin user: the historical field is null, the actor explicit.
	t.is(urlActionBody.$$_raUserId, null);
	t.is(urlActionBody.$$_triggeredBy, 'sitenova_visitor');
	t.is(urlActionBody.$$_visitorId, '7');
	t.is(urlActionBody.$$_tableName, testTableName);
	t.deepEqual(urlActionBody.primaryKeys, [{ id: 1 }]);
	t.truthy(urlActionBody.$$_date);
	t.truthy(urlActionBody.$$_actionId);

	const slackActionBody = receivedBodies.find((body) => Object.hasOwn(body, 'text'));
	t.truthy(slackActionBody);
	t.true(slackActionBody.text.includes('Site visitor (visitor id: 7, email: visitor@site.io) has added a row'));
	t.true(slackActionBody.text.includes(testTableName));
	t.true(slackActionBody.text.includes('[{"id":1}]'));
	scope.done();

	// The rule is attached to ADD_ROW only. An UPDATE_ROW report matches nothing and calls nobody.
	const updateResponse = await request(app.getHttpServer())
		.post(`/internal/sitenova/row-event/${connectionId}`)
		.send({ tableName: testTableName, event: 'UPDATE_ROW', primaryKeys: [{ id: 1 }], visitor: { uid: '7' } })
		.set('Authorization', microserviceAuthHeader())
		.set('Content-Type', 'application/json')
		.set('Accept', 'application/json');
	t.is(updateResponse.status, 200);
	t.deepEqual(JSON.parse(updateResponse.text), { actionsMatched: 0, activationResults: [] });
});

test.serial(`${currentTest} reports a failing webhook per action instead of failing the request`, async (t) => {
	const { connectionId, token, testTableName } = await createConnectionAndTable();
	const fakeUrl = 'http://www.example.com';
	await createAddRowRule(connectionId, token, testTableName, fakeUrl);

	const scope = nock(fakeUrl).post('/').times(2).reply(500, { message: 'owner endpoint is down' });

	const response = await request(app.getHttpServer())
		.post(`/internal/sitenova/row-event/${connectionId}`)
		.send({ tableName: testTableName, event: 'ADD_ROW', primaryKeys: [{ id: 2 }], visitor: { uid: '8' } })
		.set('Authorization', microserviceAuthHeader())
		.set('Content-Type', 'application/json')
		.set('Accept', 'application/json');

	t.is(response.status, 200);
	const ro = JSON.parse(response.text);
	t.is(ro.actionsMatched, 2);
	t.is(ro.activationResults.length, 2);
	t.true(ro.activationResults.every((result: { result: string }) => result.result === 'unsuccessfully'));
	scope.done();
});

test.serial(`${currentTest} rejects a missing microservice JWT (401) and a malformed body (400)`, async (t) => {
	const { connectionId, testTableName } = await createConnectionAndTable();

	const noToken = await request(app.getHttpServer())
		.post(`/internal/sitenova/row-event/${connectionId}`)
		.send({ tableName: testTableName, event: 'ADD_ROW', primaryKeys: [{ id: 1 }] })
		.set('Content-Type', 'application/json')
		.set('Accept', 'application/json');
	t.is(noToken.status, 401);

	const customEvent = await request(app.getHttpServer())
		.post(`/internal/sitenova/row-event/${connectionId}`)
		.send({ tableName: testTableName, event: 'CUSTOM', primaryKeys: [{ id: 1 }] })
		.set('Authorization', microserviceAuthHeader())
		.set('Content-Type', 'application/json')
		.set('Accept', 'application/json');
	t.is(customEvent.status, 400);

	const noKeys = await request(app.getHttpServer())
		.post(`/internal/sitenova/row-event/${connectionId}`)
		.send({ tableName: testTableName, event: 'ADD_ROW', primaryKeys: [] })
		.set('Authorization', microserviceAuthHeader())
		.set('Content-Type', 'application/json')
		.set('Accept', 'application/json');
	t.is(noKeys.status, 400);
});

currentTest = 'GET /internal/sitenova/connection/:connectionId (internal, microservice JWT)';

// The universal-backend asks for a site's credentials + end-user signing key on every cold cache.
// A generated site's first page load fires several such requests at once (one per replica,
// one per parallel API call). The key is provisioned lazily on the first request. So the first
// burst must be race-safe: every caller gets 200 and the SAME key. Exactly one
// `sitenova:enduser-jwt:<connectionId>` secret exists afterwards. The old read-then-insert produced
// a `duplicate key value violates unique constraint "IDX_f39a47aac503fe096b0c77f2b3"` 500 for
// every loser of the race.
test.serial(`${currentTest} concurrent first requests provision one signing key`, async (t) => {
	const { connectionId } = await createConnectionAndTable();

	const responses = await Promise.all(
		Array.from({ length: 8 }, () =>
			request(app.getHttpServer())
				.get(`/internal/sitenova/connection/${connectionId}`)
				.set('Authorization', microserviceAuthHeader())
				.set('Accept', 'application/json'),
		),
	);

	for (const res of responses) {
		t.is(res.status, 200, res.text);
		t.is(res.body.connection.id, connectionId);
		t.is(typeof res.body.endUserJwtKey, 'string');
	}
	const keys = new Set(responses.map((res) => res.body.endUserJwtKey as string));
	t.is(keys.size, 1, 'every concurrent request resolved to the single stored signing key');
	const [key] = keys;

	const dataSource = app.get<DataSource>(BaseType.DATA_SOURCE);
	const storedSecrets = await dataSource
		.getRepository(UserSecretEntity)
		.count({ where: { slug: `sitenova:enduser-jwt:${connectionId}` } });
	t.is(storedSecrets, 1, 'the signing key is stored once');

	const again = await request(app.getHttpServer())
		.get(`/internal/sitenova/connection/${connectionId}`)
		.set('Authorization', microserviceAuthHeader())
		.set('Accept', 'application/json');
	t.is(again.status, 200);
	t.is(again.body.endUserJwtKey, key, 'a later request returns the stored key, not a fresh one');
});

test.serial(`${currentTest} is rejected (401) without a microservice JWT`, async (t) => {
	const { connectionId } = await createConnectionAndTable();
	const res = await request(app.getHttpServer())
		.get(`/internal/sitenova/connection/${connectionId}`)
		.set('Accept', 'application/json');
	t.is(res.status, 401);
});
