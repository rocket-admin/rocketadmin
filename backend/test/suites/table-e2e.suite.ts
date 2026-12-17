/* eslint-disable @typescript-eslint/no-unused-vars */
/* eslint-disable security/detect-object-injection */
import fs from 'node:fs';
import os from 'node:os';
import { join } from 'node:path';
import { faker } from '@faker-js/faker';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import test from 'ava';
import { ValidationError } from 'class-validator';
import cookieParser from 'cookie-parser';
import supertest from 'supertest';
import { ApplicationModule } from '../../src/app.module.js';
import { WinstonLogger } from '../../src/entities/logging/winston-logger.js';
import { LogOperationTypeEnum } from '../../src/enums/log-operation-type.enum.js';
import { QueryOrderingEnum } from '../../src/enums/query-ordering.enum.js';
import { AllExceptionsFilter } from '../../src/exceptions/all-exceptions.filter.js';
import { ValidationException } from '../../src/exceptions/custom-exceptions/validation-exception.js';
import { Messages } from '../../src/exceptions/text/messages.js';
import { Cacher } from '../../src/helpers/cache/cacher.js';
import { Constants } from '../../src/helpers/constants/constants.js';
import { DatabaseModule } from '../../src/shared/database/database.module.js';
import { DatabaseService } from '../../src/shared/database/database.service.js';
import { MockFactory } from '../mock.factory.js';
import type { CreatedTableInfo } from '../utils/create-test-table.js';
import { dropTestTables } from '../utils/drop-test-tables.js';
import { getTestData } from '../utils/get-test-data.js';
import { createInitialTestUser, registerUserAndReturnUserInfo } from '../utils/register-user-and-return-user-info.js';
import { setSaasEnvVariable } from '../utils/set-saas-env-variable.js';
import { TestUtils } from '../utils/test.utils.js';

// The table e2e tests, written one time (sitenova plan 111, step 10). Each engine had a copy of
// these tests in a file of about 3,900 lines. The copies of two engines differ in a few values
// only. Those values are the `TableEngineProfile`. A test file of an engine gives its profile to
// `defineTableE2eTests`, and AVA registers the same tests for that engine.
//
// This file is not in `test/ava-tests/`, because AVA runs each file of that directory as a test
// file.

type TestData = ReturnType<typeof getTestData>;

export interface TableEngineProfile {
	// The mode of the backend that the file tests. `selfHosted` removes `IS_SAAS` and makes the
	// initial user, as the files of `non-saas-tests/` did. `saas` does not do these two steps, as
	// the files of `saas-tests/` did. A saas file gets its users from the saas service.
	setup: 'selfHosted' | 'saas';
	// The connection of this engine in the test data.
	connection: (data: TestData) => any;
	// Makes the test table with its 42 rows. Each engine has its own function for it.
	createTestTable: (connectionParams: any) => Promise<CreatedTableInfo>;
	// The type name that the engine reports for the integer primary key.
	primaryKeyDataType: string;
	// The text that the search test looks for in the second column.
	searchedDescription: string;
	// The number of rows on page 1 of the search with a `lt` and a `gt` filter and 2 rows for each
	// page. The MSSQL copy had 2 here, and the MySQL copy and the PostgreSQL copy had 1.
	rowsOnFirstPageOfSearchWithRange: number;
	// True when the engine has the six tests of `GET /table/structure/no-cache/:slug`. The MSSQL
	// copy did not have them.
	hasNoCacheStructureTests: boolean;
	// True when the engine skips two tests of `GET /table/row/:slug`: the request without a
	// primary key, and the request with an incorrect name of the primary key.
	skipsPrimaryKeyErrorTestsOfGetRow: boolean;
	// True when the file has the test of `PUT /table/rows/update/:connectionId`. Only saas copies
	// had it.
	hasBulkUpdateTest: boolean;
	// The CSV tests: two tests of the export and one test of the import. Only saas copies had
	// them. Before the import, the test changes the ids in the file (`idsChanged`) or removes the
	// id column (`idColumnDropped`, for an engine that does not accept an id in an insert).
	csvTests: 'none' | 'idsChanged' | 'idColumnDropped';
	// True when the engine has the four tests of the IN and BETWEEN filters. Only the MySQL copy
	// had them when the copies became one suite.
	hasInAndBetweenFilterTests: boolean;
	// True when the connection has master encryption. Each request then has the `masterpwd`
	// header, and the file has one more test, for an incorrect master password.
	hasMasterPassword: boolean;
}

export function defineTableE2eTests(engine: TableEngineProfile): void {
	// The MSSQL copy with a schema had `test.skip` on two tests of `GET /table/row/:slug`.
	const primaryKeyErrorTest = engine.skipsPrimaryKeyErrorTestsOfGetRow ? test.skip : test.serial;

	// The master password of a connection with master encryption. Each request of the suite sends
	// it as a default header. A test sends a different value when it sets the header itself.
	const masterPwd = engine.hasMasterPassword ? faker.internet.password() : null;
	const request = (server: Parameters<typeof supertest>[0]) =>
		masterPwd === null ? supertest(server) : supertest.agent(server).set('masterpwd', masterPwd);

	const mockFactory = new MockFactory();
	let app: INestApplication;
	let _testUtils: TestUtils;
	const testSearchedUserName = 'Vasia';
	const testTables: Array<string> = [];
	let currentTest;

	test.before(async () => {
		if (engine.setup === 'selfHosted') {
			setSaasEnvVariable();
		}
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
		if (engine.setup === 'selfHosted') {
			await createInitialTestUser(app);
		}
		app.getHttpServer().listen(0);
	});

	test.after(async () => {
		try {
			const connectionToTestDB = engine.connection(getTestData(mockFactory));
			await dropTestTables(testTables, connectionToTestDB);
			await Cacher.clearAllCache();
			await app.close();
		} catch (e) {
			console.error('After tests error ' + e);
		}
	});

	currentTest = 'GET /connection/tables/:slug';

	test.serial(`${currentTest} should return list of tables in connection`, async (t) => {
		try {
			const connectionToTestDB = engine.connection(getTestData(mockFactory));
			const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
			const { testTableName } = await engine.createTestTable(connectionToTestDB);

			testTables.push(testTableName);

			const createConnectionResponse = await request(app.getHttpServer())
				.post('/connection')
				.send(connectionToTestDB)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			const createConnectionRO = JSON.parse(createConnectionResponse.text);
			t.is(createConnectionResponse.status, 201);

			const getTablesResponse = await request(app.getHttpServer())
				.get(`/connection/tables/${createConnectionRO.id}`)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			t.is(getTablesResponse.status, 200);
			const getTablesRO = JSON.parse(getTablesResponse.text);

			t.is(typeof getTablesRO, 'object');
			t.is(getTablesRO.length > 0, true);

			const testTableIndex = getTablesRO.findIndex((t) => t.table === testTableName);

			t.is(Object.hasOwn(getTablesRO[testTableIndex], 'table'), true);
			t.is(Object.hasOwn(getTablesRO[testTableIndex], 'permissions'), true);
			t.is(typeof getTablesRO[testTableIndex].permissions, 'object');
			t.is(Object.keys(getTablesRO[testTableIndex].permissions).length, 7);
			t.is(getTablesRO[testTableIndex].table, testTableName);
			t.is(getTablesRO[testTableIndex].permissions.visibility, true);
			t.is(getTablesRO[testTableIndex].permissions.readonly, false);
			t.is(getTablesRO[testTableIndex].permissions.add, true);
			t.is(getTablesRO[testTableIndex].permissions.delete, true);
			t.is(getTablesRO[testTableIndex].permissions.edit, true);
		} catch (e) {
			console.error(e);
			throw e;
		}
	});

	if (engine.hasMasterPassword) {
		test.serial(`${currentTest} should throw an exception when master password is incorrect`, async (t) => {
			try {
				const connectionToTestDB = engine.connection(getTestData(mockFactory));
				const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
				const { testTableName } = await engine.createTestTable(connectionToTestDB);

				testTables.push(testTableName);

				const incorrectMasterPwd = faker.internet.password();
				const createConnectionResponse = await request(app.getHttpServer())
					.post('/connection')
					.send(connectionToTestDB)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				const createConnectionRO = JSON.parse(createConnectionResponse.text);
				t.is(createConnectionResponse.status, 201);

				const getTablesResponse = await request(app.getHttpServer())
					.get(`/connection/tables/${createConnectionRO.id}`)
					.set('Cookie', firstUserToken)
					.set('masterpwd', incorrectMasterPwd)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				t.is(getTablesResponse.status, 400);
				const getTablesRO = JSON.parse(getTablesResponse.text);
				t.is(typeof getTablesRO, 'object');
				t.is(getTablesRO.message, Messages.MASTER_PASSWORD_INCORRECT);
			} catch (e) {
				console.error(e);
				throw e;
			}
		});
	}

	test.serial(`${currentTest} should throw an error when connectionId not passed in request`, async (t) => {
		try {
			const connectionToTestDB = engine.connection(getTestData(mockFactory));
			const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
			const { testTableName } = await engine.createTestTable(connectionToTestDB);

			testTables.push(testTableName);

			const createConnectionResponse = await request(app.getHttpServer())
				.post('/connection')
				.send(connectionToTestDB)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			const createConnectionRO = JSON.parse(createConnectionResponse.text);
			t.is(createConnectionResponse.status, 201);

			createConnectionRO.id = '';
			const getTablesResponse = await request(app.getHttpServer())
				.get(`/connection/tables/${createConnectionRO.id}`)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			t.is(getTablesResponse.status, 404);
		} catch (e) {
			console.error(e);
			throw e;
		}
	});

	test.serial(`${currentTest} should throw an error when connection id is incorrect`, async (t) => {
		try {
			const connectionToTestDB = engine.connection(getTestData(mockFactory));
			const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
			const { testTableName } = await engine.createTestTable(connectionToTestDB);

			testTables.push(testTableName);

			const createConnectionResponse = await request(app.getHttpServer())
				.post('/connection')
				.send(connectionToTestDB)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			const createConnectionRO = JSON.parse(createConnectionResponse.text);

			t.is(createConnectionResponse.status, 201);
			createConnectionRO.id = faker.string.uuid();
			const getTablesResponse = await request(app.getHttpServer())
				.get(`/connection/tables/${createConnectionRO.id}`)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			t.is(getTablesResponse.status, 400);
			const { message } = JSON.parse(getTablesResponse.text);
			t.is(message, Messages.CONNECTION_NOT_FOUND);
		} catch (e) {
			console.error(e);
			throw e;
		}
	});

	currentTest = 'GET /table/rows/:slug';

	test.serial(
		`${currentTest} should return rows of selected table without search and without pagination`,
		async (t) => {
			try {
				const connectionToTestDB = engine.connection(getTestData(mockFactory));
				const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
				const { testTableName, testTableColumnName, testTableSecondColumnName } =
					await engine.createTestTable(connectionToTestDB);

				testTables.push(testTableName);

				const createConnectionResponse = await request(app.getHttpServer())
					.post('/connection')
					.send(connectionToTestDB)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				const createConnectionRO = JSON.parse(createConnectionResponse.text);
				t.is(createConnectionResponse.status, 201);

				const getTableRowsResponse = await request(app.getHttpServer())
					.get(`/table/rows/${createConnectionRO.id}?tableName=${testTableName}`)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				t.is(getTableRowsResponse.status, 200);

				const getTableRowsRO = JSON.parse(getTableRowsResponse.text);
				t.is(typeof getTableRowsRO, 'object');
				t.is(Object.hasOwn(getTableRowsRO, 'rows'), true);
				t.is(Object.hasOwn(getTableRowsRO, 'primaryColumns'), true);
				t.is(Object.hasOwn(getTableRowsRO, 'pagination'), true);
				t.is(getTableRowsRO.rows.length, Constants.DEFAULT_PAGINATION.perPage);
				t.is(Object.keys(getTableRowsRO.rows[1]).length, 5);
				t.is(Object.hasOwn(getTableRowsRO.rows[0], 'id'), true);
				t.is(Object.hasOwn(getTableRowsRO.rows[1], testTableColumnName), true);
				t.is(Object.hasOwn(getTableRowsRO.rows[10], testTableSecondColumnName), true);
				t.is(Object.hasOwn(getTableRowsRO.rows[15], 'created_at'), true);
				t.is(Object.hasOwn(getTableRowsRO.rows[19], 'updated_at'), true);

				t.is(typeof getTableRowsRO.primaryColumns, 'object');
				t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'column_name'), true);
				t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'data_type'), true);
			} catch (e) {
				console.error(e);
				throw e;
			}
		},
	);

	test.serial(`${currentTest} should return rows of selected table with search and without pagination`, async (t) => {
		try {
			const connectionToTestDB = engine.connection(getTestData(mockFactory));
			const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
			const { testTableName, testTableColumnName, testTableSecondColumnName } =
				await engine.createTestTable(connectionToTestDB);

			testTables.push(testTableName);

			const createConnectionResponse = await request(app.getHttpServer())
				.post('/connection')
				.send(connectionToTestDB)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			const createConnectionRO = JSON.parse(createConnectionResponse.text);
			t.is(createConnectionResponse.status, 201);

			const createTableSettingsDTO = mockFactory.generateTableSettings(
				createConnectionRO.id,
				testTableName,
				['id'],
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
			);

			const createPersonalTableSettingsDTO = mockFactory.generatePersonalTableSettingsDto(
				undefined,
				3,
				undefined,
				undefined,
			);

			const createPersonalTableSettingsResponse = await request(app.getHttpServer())
				.put(`/settings/personal/${createConnectionRO.id}`)
				.query({ tableName: testTableName })
				.send(createPersonalTableSettingsDTO)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');

			t.is(createPersonalTableSettingsResponse.status, 200);

			const createTableSettingsResponse = await request(app.getHttpServer())
				.post(`/settings?connectionId=${createConnectionRO.id}&tableName=${testTableName}`)
				.send(createTableSettingsDTO)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');

			t.is(createTableSettingsResponse.status, 201);

			const searchedDescription = engine.searchedDescription;

			const getTableRowsResponse = await request(app.getHttpServer())
				.get(`/table/rows/${createConnectionRO.id}?tableName=${testTableName}&search=${searchedDescription}`)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			t.is(getTableRowsResponse.status, 200);
			const getTableRowsRO = JSON.parse(getTableRowsResponse.text);

			t.is(typeof getTableRowsRO, 'object');
			t.is(Object.hasOwn(getTableRowsRO, 'rows'), true);
			t.is(Object.hasOwn(getTableRowsRO, 'primaryColumns'), true);
			t.is(Object.hasOwn(getTableRowsRO, 'pagination'), true);
			t.is(getTableRowsRO.rows.length, 1);
			t.is(Object.keys(getTableRowsRO.rows[0]).length, 5);
			t.is(getTableRowsRO.rows[0].id, parseInt(searchedDescription, 10));
			t.is(Object.hasOwn(getTableRowsRO.rows[0], testTableColumnName), true);
			t.is(Object.hasOwn(getTableRowsRO.rows[0], testTableSecondColumnName), true);
			t.is(Object.hasOwn(getTableRowsRO.rows[0], 'created_at'), true);
			t.is(Object.hasOwn(getTableRowsRO.rows[0], 'updated_at'), true);
			t.is(typeof getTableRowsRO.primaryColumns, 'object');
			t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'column_name'), true);
			t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'data_type'), true);
		} catch (e) {
			console.error(e);
			throw e;
		}
	});

	test.serial(`${currentTest} should return page of all rows with pagination page=1, perPage=2`, async (t) => {
		try {
			const connectionToTestDB = engine.connection(getTestData(mockFactory));
			const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
			const { testTableName, testTableColumnName } = await engine.createTestTable(connectionToTestDB);

			testTables.push(testTableName);

			const createConnectionResponse = await request(app.getHttpServer())
				.post('/connection')
				.send(connectionToTestDB)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			const createConnectionRO = JSON.parse(createConnectionResponse.text);
			t.is(createConnectionResponse.status, 201);

			const createTableSettingsDTO = mockFactory.generateTableSettings(
				createConnectionRO.id,
				testTableName,
				['id'],
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
			);

			const createPersonalTableSettingsDTO = mockFactory.generatePersonalTableSettingsDto(
				undefined,
				3,
				undefined,
				undefined,
			);

			const createPersonalTableSettingsResponse = await request(app.getHttpServer())
				.put(`/settings/personal/${createConnectionRO.id}`)
				.query({ tableName: testTableName })
				.send(createPersonalTableSettingsDTO)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');

			t.is(createPersonalTableSettingsResponse.status, 200);

			const createTableSettingsResponse = await request(app.getHttpServer())
				.post(`/settings?connectionId=${createConnectionRO.id}&tableName=${testTableName}`)
				.send(createTableSettingsDTO)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			t.is(createTableSettingsResponse.status, 201);

			const getTableRowsResponse = await request(app.getHttpServer())
				.get(`/table/rows/${createConnectionRO.id}?tableName=${testTableName}&page=1&perPage=2`)
				.set('Content-Type', 'application/json')
				.set('Cookie', firstUserToken)
				.set('Accept', 'application/json');
			t.is(getTableRowsResponse.status, 200);
			const getTableRowsRO = JSON.parse(getTableRowsResponse.text);

			t.is(typeof getTableRowsRO, 'object');
			t.is(Object.hasOwn(getTableRowsRO, 'rows'), true);
			t.is(Object.hasOwn(getTableRowsRO, 'primaryColumns'), true);
			t.is(Object.hasOwn(getTableRowsRO, 'pagination'), true);
			t.is(getTableRowsRO.rows.length, 2);
			t.is(Object.keys(getTableRowsRO.rows[1]).length, 5);
			t.is(Object.hasOwn(getTableRowsRO.rows[0], 'id'), true);
			t.is(Object.hasOwn(getTableRowsRO.rows[1], testTableColumnName), true);

			t.is(typeof getTableRowsRO.primaryColumns, 'object');
			t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'column_name'), true);
			t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'data_type'), true);
			t.is(getTableRowsRO.primaryColumns[0].column_name, 'id');
			t.is(getTableRowsRO.primaryColumns[0].data_type, engine.primaryKeyDataType);

			t.is(getTableRowsRO.pagination.total, 42);
			t.is(getTableRowsRO.pagination.lastPage, 21);
			t.is(getTableRowsRO.pagination.perPage, 2);
			t.is(getTableRowsRO.pagination.currentPage, 1);
		} catch (e) {
			console.error(e);
			throw e;
		}
	});

	test.serial(`${currentTest} should return page of all rows with pagination page=3, perPage=2`, async (t) => {
		try {
			const connectionToTestDB = engine.connection(getTestData(mockFactory));
			const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
			const { testTableName, testTableColumnName } = await engine.createTestTable(connectionToTestDB);

			testTables.push(testTableName);

			const createConnectionResponse = await request(app.getHttpServer())
				.post('/connection')
				.send(connectionToTestDB)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			const createConnectionRO = JSON.parse(createConnectionResponse.text);
			t.is(createConnectionResponse.status, 201);

			const createTableSettingsDTO = mockFactory.generateTableSettings(
				createConnectionRO.id,
				testTableName,
				['id'],
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
			);

			const createPersonalTableSettingsDTO = mockFactory.generatePersonalTableSettingsDto(
				undefined,
				3,
				undefined,
				undefined,
			);

			const createPersonalTableSettingsResponse = await request(app.getHttpServer())
				.put(`/settings/personal/${createConnectionRO.id}`)
				.query({ tableName: testTableName })
				.send(createPersonalTableSettingsDTO)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');

			t.is(createPersonalTableSettingsResponse.status, 200);

			const createTableSettingsResponse = await request(app.getHttpServer())
				.post(`/settings?connectionId=${createConnectionRO.id}&tableName=${testTableName}`)
				.send(createTableSettingsDTO)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			t.is(createTableSettingsResponse.status, 201);

			const getTableRowsResponse = await request(app.getHttpServer())
				.get(`/table/rows/${createConnectionRO.id}?tableName=${testTableName}&page=3&perPage=2`)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			t.is(getTableRowsResponse.status, 200);
			const getTableRowsRO = JSON.parse(getTableRowsResponse.text);

			t.is(typeof getTableRowsRO, 'object');
			t.is(Object.hasOwn(getTableRowsRO, 'rows'), true);
			t.is(Object.hasOwn(getTableRowsRO, 'primaryColumns'), true);
			t.is(Object.hasOwn(getTableRowsRO, 'pagination'), true);
			t.is(getTableRowsRO.rows.length, 2);
			t.is(Object.keys(getTableRowsRO.rows[1]).length, 5);
			t.is(Object.hasOwn(getTableRowsRO.rows[0], 'id'), true);
			t.is(Object.hasOwn(getTableRowsRO.rows[1], testTableColumnName), true);

			t.is(typeof getTableRowsRO.primaryColumns, 'object');
			t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'column_name'), true);
			t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'data_type'), true);
			t.is(getTableRowsRO.primaryColumns[0].column_name, 'id');
			t.is(getTableRowsRO.primaryColumns[0].data_type, engine.primaryKeyDataType);

			t.is(getTableRowsRO.pagination.total, 42);
			t.is(getTableRowsRO.pagination.lastPage, 21);
			t.is(getTableRowsRO.pagination.perPage, 2);
			t.is(getTableRowsRO.pagination.currentPage, 3);
		} catch (e) {
			console.error(e);
			throw e;
		}
	});

	test.serial(
		`${currentTest} with search, with pagination, without sorting
	should return all found rows with pagination page=1 perPage=2`,
		async (t) => {
			try {
				const connectionToTestDB = engine.connection(getTestData(mockFactory));
				const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
				const { testTableName, testTableColumnName } = await engine.createTestTable(connectionToTestDB);

				testTables.push(testTableName);

				const createConnectionResponse = await request(app.getHttpServer())
					.post('/connection')
					.send(connectionToTestDB)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				const createConnectionRO = JSON.parse(createConnectionResponse.text);
				t.is(createConnectionResponse.status, 201);

				const createTableSettingsDTO = mockFactory.generateTableSettings(
					createConnectionRO.id,
					testTableName,
					[testTableColumnName],
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
				);

				const createPersonalTableSettingsDTO = mockFactory.generatePersonalTableSettingsDto(
					undefined,
					3,
					undefined,
					undefined,
				);

				const createPersonalTableSettingsResponse = await request(app.getHttpServer())
					.put(`/settings/personal/${createConnectionRO.id}`)
					.query({ tableName: testTableName })
					.send(createPersonalTableSettingsDTO)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');

				t.is(createPersonalTableSettingsResponse.status, 200);

				const createTableSettingsResponse = await request(app.getHttpServer())
					.post(`/settings?connectionId=${createConnectionRO.id}&tableName=${testTableName}`)
					.send(createTableSettingsDTO)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				t.is(createTableSettingsResponse.status, 201);

				const getTableRowsResponse = await request(app.getHttpServer())
					.get(
						`/table/rows/${createConnectionRO.id}?tableName=${testTableName}&search=${testSearchedUserName}&page=1&perPage=2`,
					)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				t.is(getTableRowsResponse.status, 200);
				const getTableRowsRO = JSON.parse(getTableRowsResponse.text);

				t.is(typeof getTableRowsRO, 'object');
				t.is(Object.hasOwn(getTableRowsRO, 'rows'), true);
				t.is(Object.hasOwn(getTableRowsRO, 'primaryColumns'), true);
				t.is(Object.hasOwn(getTableRowsRO, 'pagination'), true);
				t.is(getTableRowsRO.rows.length, 2);
				t.is(Object.keys(getTableRowsRO.rows[0]).length, 5);
				t.is(getTableRowsRO.rows[0][testTableColumnName], testSearchedUserName);
				t.is(typeof getTableRowsRO.primaryColumns, 'object');
				t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'column_name'), true);
				t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'data_type'), true);
				t.is(getTableRowsRO.primaryColumns[0].column_name, 'id');
				t.is(getTableRowsRO.primaryColumns[0].data_type, engine.primaryKeyDataType);

				t.is(getTableRowsRO.pagination.total, 3);
				t.is(getTableRowsRO.pagination.lastPage, 2);
				t.is(getTableRowsRO.pagination.perPage, 2);
				t.is(getTableRowsRO.pagination.currentPage, 1);
			} catch (e) {
				console.error(e);
				throw e;
			}
		},
	);

	test.serial(
		`${currentTest} with search, with pagination, without sorting
	should return all found rows with pagination page=1 perPage=3`,
		async (t) => {
			try {
				const connectionToTestDB = engine.connection(getTestData(mockFactory));
				const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
				const { testTableName, testTableColumnName } = await engine.createTestTable(connectionToTestDB);

				testTables.push(testTableName);

				const createConnectionResponse = await request(app.getHttpServer())
					.post('/connection')
					.send(connectionToTestDB)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				const createConnectionRO = JSON.parse(createConnectionResponse.text);
				t.is(createConnectionResponse.status, 201);

				const createTableSettingsDTO = mockFactory.generateTableSettings(
					createConnectionRO.id,
					testTableName,
					[testTableColumnName],
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
				);

				const createPersonalTableSettingsDTO = mockFactory.generatePersonalTableSettingsDto(
					undefined,
					3,
					undefined,
					undefined,
				);

				const createPersonalTableSettingsResponse = await request(app.getHttpServer())
					.put(`/settings/personal/${createConnectionRO.id}`)
					.query({ tableName: testTableName })
					.send(createPersonalTableSettingsDTO)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');

				t.is(createPersonalTableSettingsResponse.status, 200);

				const createTableSettingsResponse = await request(app.getHttpServer())
					.post(`/settings?connectionId=${createConnectionRO.id}&tableName=${testTableName}`)
					.send(createTableSettingsDTO)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				t.is(createTableSettingsResponse.status, 201);

				const getTableRowsResponse = await request(app.getHttpServer())
					.get(
						`/table/rows/${createConnectionRO.id}?tableName=${testTableName}&search=${testSearchedUserName}&page=1&perPage=2`,
					)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				t.is(getTableRowsResponse.status, 200);
				const getTableRowsRO = JSON.parse(getTableRowsResponse.text);

				t.is(typeof getTableRowsRO, 'object');
				t.is(Object.hasOwn(getTableRowsRO, 'rows'), true);
				t.is(Object.hasOwn(getTableRowsRO, 'primaryColumns'), true);
				t.is(Object.hasOwn(getTableRowsRO, 'pagination'), true);
				t.is(getTableRowsRO.rows.length, 2);
				t.is(Object.keys(getTableRowsRO.rows[0]).length, 5);
				t.is(getTableRowsRO.rows[0][testTableColumnName], testSearchedUserName);
				t.is(typeof getTableRowsRO.primaryColumns, 'object');
				t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'column_name'), true);
				t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'data_type'), true);
				t.is(getTableRowsRO.primaryColumns[0].column_name, 'id');
				t.is(getTableRowsRO.primaryColumns[0].data_type, engine.primaryKeyDataType);

				t.is(getTableRowsRO.pagination.total, 3);
				t.is(getTableRowsRO.pagination.lastPage, 2);
				t.is(getTableRowsRO.pagination.perPage, 2);
				t.is(getTableRowsRO.pagination.currentPage, 1);
			} catch (e) {
				console.error(e);
				throw e;
			}
		},
	);

	test.serial(
		`${currentTest} without search and without pagination and with sorting
	should return all found rows with sorting ids by DESC`,
		async (t) => {
			try {
				const connectionToTestDB = engine.connection(getTestData(mockFactory));
				const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
				const { testTableName, testTableColumnName } = await engine.createTestTable(connectionToTestDB);

				testTables.push(testTableName);

				const createConnectionResponse = await request(app.getHttpServer())
					.post('/connection')
					.send(connectionToTestDB)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				const createConnectionRO = JSON.parse(createConnectionResponse.text);
				t.is(createConnectionResponse.status, 201);

				const createTableSettingsDTO = mockFactory.generateTableSettings(
					createConnectionRO.id,
					testTableName,
					[testTableColumnName],
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
				);

				const createPersonalTableSettingsDTO = mockFactory.generatePersonalTableSettingsDto(
					undefined,
					42,
					QueryOrderingEnum.DESC,
					'id',
				);

				const createPersonalTableSettingsResponse = await request(app.getHttpServer())
					.put(`/settings/personal/${createConnectionRO.id}`)
					.query({ tableName: testTableName })
					.send(createPersonalTableSettingsDTO)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');

				t.is(createPersonalTableSettingsResponse.status, 200);

				const createTableSettingsResponse = await request(app.getHttpServer())
					.post(`/settings?connectionId=${createConnectionRO.id}&tableName=${testTableName}`)
					.send(createTableSettingsDTO)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				t.is(createTableSettingsResponse.status, 201);

				const getTableRowsResponse = await request(app.getHttpServer())
					.get(`/table/rows/${createConnectionRO.id}?tableName=${testTableName}`)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				t.is(getTableRowsResponse.status, 200);
				const getTableRowsRO = JSON.parse(getTableRowsResponse.text);

				t.is(typeof getTableRowsRO, 'object');
				t.is(Object.hasOwn(getTableRowsRO, 'rows'), true);
				t.is(Object.hasOwn(getTableRowsRO, 'primaryColumns'), true);
				t.is(Object.hasOwn(getTableRowsRO, 'pagination'), true);
				t.is(getTableRowsRO.rows.length, 42);
				t.is(Object.keys(getTableRowsRO.rows[1]).length, 5);
				t.is(getTableRowsRO.rows[0].id, 42);
				t.is(getTableRowsRO.rows[1].id, 41);
				t.is(getTableRowsRO.rows[41].id, 1);

				t.is(typeof getTableRowsRO.primaryColumns, 'object');
				t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'column_name'), true);
				t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'data_type'), true);
			} catch (e) {
				console.error(e);
				throw e;
			}
		},
	);

	test.serial(
		`${currentTest} without search and without pagination and with sorting
	should return all found rows with sorting ids by ASC`,
		async (t) => {
			try {
				const connectionToTestDB = engine.connection(getTestData(mockFactory));
				const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
				const { testTableName, testTableColumnName } = await engine.createTestTable(connectionToTestDB);

				testTables.push(testTableName);

				const createConnectionResponse = await request(app.getHttpServer())
					.post('/connection')
					.send(connectionToTestDB)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				const createConnectionRO = JSON.parse(createConnectionResponse.text);
				t.is(createConnectionResponse.status, 201);

				const createTableSettingsDTO = mockFactory.generateTableSettings(
					createConnectionRO.id,
					testTableName,
					[testTableColumnName],
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
				);

				const createPersonalTableSettingsDTO = mockFactory.generatePersonalTableSettingsDto(
					undefined,
					42,
					QueryOrderingEnum.ASC,
					'id',
				);

				const createPersonalTableSettingsResponse = await request(app.getHttpServer())
					.put(`/settings/personal/${createConnectionRO.id}`)
					.query({ tableName: testTableName })
					.send(createPersonalTableSettingsDTO)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');

				t.is(createPersonalTableSettingsResponse.status, 200);

				const createTableSettingsResponse = await request(app.getHttpServer())
					.post(`/settings?connectionId=${createConnectionRO.id}&tableName=${testTableName}`)
					.send(createTableSettingsDTO)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				t.is(createTableSettingsResponse.status, 201);

				const getTableRowsResponse = await request(app.getHttpServer())
					.get(`/table/rows/${createConnectionRO.id}?tableName=${testTableName}`)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				t.is(getTableRowsResponse.status, 200);
				const getTableRowsRO = JSON.parse(getTableRowsResponse.text);

				t.is(typeof getTableRowsRO, 'object');
				t.is(Object.hasOwn(getTableRowsRO, 'rows'), true);
				t.is(Object.hasOwn(getTableRowsRO, 'primaryColumns'), true);
				t.is(Object.hasOwn(getTableRowsRO, 'pagination'), true);
				t.is(getTableRowsRO.rows.length, 42);
				t.is(Object.keys(getTableRowsRO.rows[1]).length, 5);
				t.is(getTableRowsRO.rows[0].id, 1);
				t.is(getTableRowsRO.rows[1].id, 2);
				t.is(getTableRowsRO.rows[41].id, 42);

				t.is(typeof getTableRowsRO.primaryColumns, 'object');
				t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'column_name'), true);
				t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'data_type'), true);
			} catch (e) {
				console.error(e);
				throw e;
			}
		},
	);

	test.serial(
		`${currentTest} without search and with pagination and with sorting
	should return all found rows with sorting ports by DESC and with pagination page=1, perPage=2`,
		async (t) => {
			try {
				const connectionToTestDB = engine.connection(getTestData(mockFactory));
				const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
				const { testTableName, testTableColumnName } = await engine.createTestTable(connectionToTestDB);

				testTables.push(testTableName);

				const createConnectionResponse = await request(app.getHttpServer())
					.post('/connection')
					.send(connectionToTestDB)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				const createConnectionRO = JSON.parse(createConnectionResponse.text);
				t.is(createConnectionResponse.status, 201);

				const createTableSettingsDTO = mockFactory.generateTableSettings(
					createConnectionRO.id,
					testTableName,
					[testTableColumnName],
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
				);

				const createPersonalTableSettingsDTO = mockFactory.generatePersonalTableSettingsDto(
					undefined,
					3,
					QueryOrderingEnum.DESC,
					'id',
				);

				const createPersonalTableSettingsResponse = await request(app.getHttpServer())
					.put(`/settings/personal/${createConnectionRO.id}`)
					.query({ tableName: testTableName })
					.send(createPersonalTableSettingsDTO)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');

				t.is(createPersonalTableSettingsResponse.status, 200);

				const createTableSettingsResponse = await request(app.getHttpServer())
					.post(`/settings?connectionId=${createConnectionRO.id}&tableName=${testTableName}`)
					.send(createTableSettingsDTO)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				t.is(createTableSettingsResponse.status, 201);

				const getTableRowsResponse = await request(app.getHttpServer())
					.get(`/table/rows/${createConnectionRO.id}?tableName=${testTableName}&page=1&perPage=2`)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				t.is(getTableRowsResponse.status, 200);

				const getTableRowsRO = JSON.parse(getTableRowsResponse.text);

				t.is(typeof getTableRowsRO, 'object');
				t.is(Object.hasOwn(getTableRowsRO, 'rows'), true);
				t.is(Object.hasOwn(getTableRowsRO, 'primaryColumns'), true);
				t.is(Object.hasOwn(getTableRowsRO, 'pagination'), true);
				t.is(getTableRowsRO.rows.length, 2);
				t.is(Object.keys(getTableRowsRO.rows[1]).length, 5);
				t.is(getTableRowsRO.rows[0].id, 42);
				t.is(getTableRowsRO.rows[1].id, 41);

				t.is(typeof getTableRowsRO.primaryColumns, 'object');
				t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'column_name'), true);
				t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'data_type'), true);
			} catch (e) {
				console.error(e);
				throw e;
			}
		},
	);

	test.serial(
		`${currentTest} should return all found rows with sorting ports by ASC and with pagination page=1, perPage=2`,
		async (t) => {
			try {
				const connectionToTestDB = engine.connection(getTestData(mockFactory));
				const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
				const { testTableName, testTableColumnName } = await engine.createTestTable(connectionToTestDB);

				testTables.push(testTableName);

				const createConnectionResponse = await request(app.getHttpServer())
					.post('/connection')
					.send(connectionToTestDB)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				const createConnectionRO = JSON.parse(createConnectionResponse.text);
				t.is(createConnectionResponse.status, 201);

				const createTableSettingsDTO = mockFactory.generateTableSettings(
					createConnectionRO.id,
					testTableName,
					[testTableColumnName],
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
				);

				const createPersonalTableSettingsDTO = mockFactory.generatePersonalTableSettingsDto(
					undefined,
					3,
					QueryOrderingEnum.ASC,
					'id',
				);

				const createPersonalTableSettingsResponse = await request(app.getHttpServer())
					.put(`/settings/personal/${createConnectionRO.id}`)
					.query({ tableName: testTableName })
					.send(createPersonalTableSettingsDTO)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');

				t.is(createPersonalTableSettingsResponse.status, 200);

				const createTableSettingsResponse = await request(app.getHttpServer())
					.post(`/settings?connectionId=${createConnectionRO.id}&tableName=${testTableName}`)
					.send(createTableSettingsDTO)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				t.is(createTableSettingsResponse.status, 201);

				const getTableRowsResponse = await request(app.getHttpServer())
					.get(`/table/rows/${createConnectionRO.id}?tableName=${testTableName}&page=1&perPage=2`)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				t.is(getTableRowsResponse.status, 200);

				const getTableRowsRO = JSON.parse(getTableRowsResponse.text);

				t.is(typeof getTableRowsRO, 'object');
				t.is(Object.hasOwn(getTableRowsRO, 'rows'), true);
				t.is(Object.hasOwn(getTableRowsRO, 'primaryColumns'), true);
				t.is(Object.hasOwn(getTableRowsRO, 'pagination'), true);
				t.is(getTableRowsRO.rows.length, 2);
				t.is(Object.keys(getTableRowsRO.rows[1]).length, 5);
				t.is(getTableRowsRO.rows[0].id, 1);
				t.is(getTableRowsRO.rows[1].id, 2);

				t.is(typeof getTableRowsRO.primaryColumns, 'object');
				t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'column_name'), true);
				t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'data_type'), true);
			} catch (e) {
				console.error(e);
				throw e;
			}
		},
	);

	test.serial(
		`${currentTest} should return all found rows with sorting ports by DESC and with pagination page=2, perPage=3`,
		async (t) => {
			try {
				const connectionToTestDB = engine.connection(getTestData(mockFactory));
				const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
				const { testTableName, testTableColumnName } = await engine.createTestTable(connectionToTestDB);

				testTables.push(testTableName);

				const createConnectionResponse = await request(app.getHttpServer())
					.post('/connection')
					.send(connectionToTestDB)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				const createConnectionRO = JSON.parse(createConnectionResponse.text);
				t.is(createConnectionResponse.status, 201);

				const createTableSettingsDTO = mockFactory.generateTableSettings(
					createConnectionRO.id,
					testTableName,
					[testTableColumnName],
					undefined,

					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
				);

				const createPersonalTableSettingsDTO = mockFactory.generatePersonalTableSettingsDto(
					undefined,
					3,
					QueryOrderingEnum.DESC,
					'id',
				);

				const createPersonalTableSettingsResponse = await request(app.getHttpServer())
					.put(`/settings/personal/${createConnectionRO.id}`)
					.query({ tableName: testTableName })
					.send(createPersonalTableSettingsDTO)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');

				t.is(createPersonalTableSettingsResponse.status, 200);

				const createTableSettingsResponse = await request(app.getHttpServer())
					.post(`/settings?connectionId=${createConnectionRO.id}&tableName=${testTableName}`)
					.send(createTableSettingsDTO)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				t.is(createTableSettingsResponse.status, 201);

				const getTableRowsResponse = await request(app.getHttpServer())
					.get(`/table/rows/${createConnectionRO.id}?tableName=${testTableName}&page=2&perPage=3`)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				t.is(getTableRowsResponse.status, 200);

				const getTableRowsRO = JSON.parse(getTableRowsResponse.text);

				t.is(typeof getTableRowsRO, 'object');
				t.is(Object.hasOwn(getTableRowsRO, 'rows'), true);
				t.is(Object.hasOwn(getTableRowsRO, 'primaryColumns'), true);
				t.is(Object.hasOwn(getTableRowsRO, 'pagination'), true);
				t.is(getTableRowsRO.rows.length, 3);
				t.is(Object.keys(getTableRowsRO.rows[1]).length, 5);
				t.is(getTableRowsRO.rows[0].id, 39);
				t.is(getTableRowsRO.rows[1].id, 38);

				t.is(typeof getTableRowsRO.primaryColumns, 'object');
				t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'column_name'), true);
				t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'data_type'), true);
			} catch (e) {
				console.error(e);
				throw e;
			}
		},
	);

	test.serial(
		`${currentTest} with search, with pagination and with sorting
	should return all found rows with search, pagination: page=1, perPage=2 and DESC sorting`,
		async (t) => {
			try {
				const connectionToTestDB = engine.connection(getTestData(mockFactory));
				const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
				const { testTableName, testTableColumnName } = await engine.createTestTable(connectionToTestDB);

				testTables.push(testTableName);

				const createConnectionResponse = await request(app.getHttpServer())
					.post('/connection')
					.send(connectionToTestDB)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				const createConnectionRO = JSON.parse(createConnectionResponse.text);
				t.is(createConnectionResponse.status, 201);

				const createTableSettingsDTO = mockFactory.generateTableSettings(
					createConnectionRO.id,
					testTableName,
					[testTableColumnName],
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
				);

				const createPersonalTableSettingsDTO = mockFactory.generatePersonalTableSettingsDto(
					undefined,
					3,
					QueryOrderingEnum.DESC,
					'id',
				);

				const createPersonalTableSettingsResponse = await request(app.getHttpServer())
					.put(`/settings/personal/${createConnectionRO.id}`)
					.query({ tableName: testTableName })
					.send(createPersonalTableSettingsDTO)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');

				t.is(createPersonalTableSettingsResponse.status, 200);

				const createTableSettingsResponse = await request(app.getHttpServer())
					.post(`/settings?connectionId=${createConnectionRO.id}&tableName=${testTableName}`)
					.send(createTableSettingsDTO)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				t.is(createTableSettingsResponse.status, 201);

				const getTableRowsResponse = await request(app.getHttpServer())
					.get(
						`/table/rows/${createConnectionRO.id}?tableName=${testTableName}&page=1&perPage=2&search=${testSearchedUserName}`,
					)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				t.is(getTableRowsResponse.status, 200);

				const getTableRowsRO = JSON.parse(getTableRowsResponse.text);

				t.is(typeof getTableRowsRO, 'object');
				t.is(Object.hasOwn(getTableRowsRO, 'rows'), true);
				t.is(Object.hasOwn(getTableRowsRO, 'primaryColumns'), true);
				t.is(Object.hasOwn(getTableRowsRO, 'pagination'), true);
				t.is(getTableRowsRO.rows.length, 2);
				t.is(Object.keys(getTableRowsRO.rows[1]).length, 5);
				t.is(getTableRowsRO.rows[0].id, 38);
				t.is(getTableRowsRO.rows[1].id, 22);
				t.is(getTableRowsRO.pagination.currentPage, 1);
				t.is(getTableRowsRO.pagination.perPage, 2);

				t.is(typeof getTableRowsRO.primaryColumns, 'object');
				t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'column_name'), true);
				t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'data_type'), true);
			} catch (e) {
				console.error(e);
				throw e;
			}
		},
	);

	test.serial(
		`${currentTest} with search, with pagination and with sorting
	should return all found rows with search, pagination: page=2, perPage=2 and DESC sorting`,
		async (t) => {
			try {
				const connectionToTestDB = engine.connection(getTestData(mockFactory));
				const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
				const { testTableName, testTableColumnName } = await engine.createTestTable(connectionToTestDB);

				testTables.push(testTableName);

				const createConnectionResponse = await request(app.getHttpServer())
					.post('/connection')
					.send(connectionToTestDB)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				const createConnectionRO = JSON.parse(createConnectionResponse.text);
				t.is(createConnectionResponse.status, 201);

				const createTableSettingsDTO = mockFactory.generateTableSettings(
					createConnectionRO.id,
					testTableName,
					[testTableColumnName],
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
				);

				const createPersonalTableSettingsDTO = mockFactory.generatePersonalTableSettingsDto(
					undefined,
					3,
					QueryOrderingEnum.DESC,
					'id',
				);

				const createPersonalTableSettingsResponse = await request(app.getHttpServer())
					.put(`/settings/personal/${createConnectionRO.id}`)
					.query({ tableName: testTableName })
					.send(createPersonalTableSettingsDTO)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');

				t.is(createPersonalTableSettingsResponse.status, 200);

				const createTableSettingsResponse = await request(app.getHttpServer())
					.post(`/settings?connectionId=${createConnectionRO.id}&tableName=${testTableName}`)
					.send(createTableSettingsDTO)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				t.is(createTableSettingsResponse.status, 201);

				const getTableRowsResponse = await request(app.getHttpServer())
					.get(
						`/table/rows/${createConnectionRO.id}?tableName=${testTableName}&page=2&perPage=2&search=${testSearchedUserName}`,
					)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				t.is(getTableRowsResponse.status, 200);

				const getTableRowsRO = JSON.parse(getTableRowsResponse.text);

				t.is(typeof getTableRowsRO, 'object');
				t.is(Object.hasOwn(getTableRowsRO, 'rows'), true);
				t.is(Object.hasOwn(getTableRowsRO, 'primaryColumns'), true);
				t.is(Object.hasOwn(getTableRowsRO, 'pagination'), true);
				t.is(getTableRowsRO.rows.length, 1);
				t.is(Object.keys(getTableRowsRO.rows[0]).length, 5);
				t.is(getTableRowsRO.rows[0].id, 1);
				t.is(getTableRowsRO.pagination.currentPage, 2);
				t.is(getTableRowsRO.pagination.perPage, 2);

				t.is(typeof getTableRowsRO.primaryColumns, 'object');
				t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'column_name'), true);
				t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'data_type'), true);
			} catch (e) {
				console.error(e);
				throw e;
			}
		},
	);

	test.serial(
		`${currentTest} with search, with pagination and with sorting
	should return all found rows with search, pagination: page=1, perPage=2 and ASC sorting`,
		async (t) => {
			try {
				const connectionToTestDB = engine.connection(getTestData(mockFactory));
				const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
				const { testTableName, testTableColumnName } = await engine.createTestTable(connectionToTestDB);

				testTables.push(testTableName);

				const createConnectionResponse = await request(app.getHttpServer())
					.post('/connection')
					.send(connectionToTestDB)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				const createConnectionRO = JSON.parse(createConnectionResponse.text);
				t.is(createConnectionResponse.status, 201);
				const createTableSettingsDTO = mockFactory.generateTableSettings(
					createConnectionRO.id,
					testTableName,
					[testTableColumnName],
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
				);

				const createPersonalTableSettingsDTO = mockFactory.generatePersonalTableSettingsDto(
					undefined,
					3,
					QueryOrderingEnum.ASC,
					'id',
				);

				const createPersonalTableSettingsResponse = await request(app.getHttpServer())
					.put(`/settings/personal/${createConnectionRO.id}`)
					.query({ tableName: testTableName })
					.send(createPersonalTableSettingsDTO)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');

				t.is(createPersonalTableSettingsResponse.status, 200);

				const createTableSettingsResponse = await request(app.getHttpServer())
					.post(`/settings?connectionId=${createConnectionRO.id}&tableName=${testTableName}`)
					.send(createTableSettingsDTO)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				t.is(createTableSettingsResponse.status, 201);

				const getTableRowsResponse = await request(app.getHttpServer())
					.get(
						`/table/rows/${createConnectionRO.id}?tableName=${testTableName}&page=1&perPage=2&search=${testSearchedUserName}`,
					)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');

				t.is(getTableRowsResponse.status, 200);

				const getTableRowsRO = JSON.parse(getTableRowsResponse.text);

				t.is(typeof getTableRowsRO, 'object');
				t.is(Object.hasOwn(getTableRowsRO, 'rows'), true);
				t.is(Object.hasOwn(getTableRowsRO, 'primaryColumns'), true);
				t.is(Object.hasOwn(getTableRowsRO, 'pagination'), true);
				t.is(getTableRowsRO.rows.length, 2);
				t.is(Object.keys(getTableRowsRO.rows[0]).length, 5);
				t.is(getTableRowsRO.rows[0].id, 1);
				t.is(getTableRowsRO.rows[1].id, 22);
				t.is(getTableRowsRO.pagination.currentPage, 1);
				t.is(getTableRowsRO.pagination.perPage, 2);

				t.is(typeof getTableRowsRO.primaryColumns, 'object');
				t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'column_name'), true);
				t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'data_type'), true);
			} catch (e) {
				console.error(e);
				throw e;
			}
		},
	);

	test.serial(
		`${currentTest} with search, with pagination and with sorting
	should return all found rows with search, pagination: page=2, perPage=2 and ASC sorting`,
		async (t) => {
			try {
				const connectionToTestDB = engine.connection(getTestData(mockFactory));
				const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
				const { testTableName, testTableColumnName } = await engine.createTestTable(connectionToTestDB);

				testTables.push(testTableName);

				const createConnectionResponse = await request(app.getHttpServer())
					.post('/connection')
					.send(connectionToTestDB)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				const createConnectionRO = JSON.parse(createConnectionResponse.text);
				t.is(createConnectionResponse.status, 201);

				const createTableSettingsDTO = mockFactory.generateTableSettings(
					createConnectionRO.id,
					testTableName,
					[testTableColumnName],
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
				);

				const createPersonalTableSettingsDTO = mockFactory.generatePersonalTableSettingsDto(
					undefined,
					3,
					QueryOrderingEnum.ASC,
					'id',
				);

				const createPersonalTableSettingsResponse = await request(app.getHttpServer())
					.put(`/settings/personal/${createConnectionRO.id}`)
					.query({ tableName: testTableName })
					.send(createPersonalTableSettingsDTO)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');

				t.is(createPersonalTableSettingsResponse.status, 200);

				const createTableSettingsResponse = await request(app.getHttpServer())
					.post(`/settings?connectionId=${createConnectionRO.id}&tableName=${testTableName}`)
					.send(createTableSettingsDTO)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				t.is(createTableSettingsResponse.status, 201);

				const getTableRowsResponse = await request(app.getHttpServer())
					.get(
						`/table/rows/${createConnectionRO.id}?tableName=${testTableName}&page=2&perPage=2&search=${testSearchedUserName}`,
					)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				t.is(getTableRowsResponse.status, 200);

				const getTableRowsRO = JSON.parse(getTableRowsResponse.text);

				t.is(typeof getTableRowsRO, 'object');
				t.is(Object.hasOwn(getTableRowsRO, 'rows'), true);
				t.is(Object.hasOwn(getTableRowsRO, 'primaryColumns'), true);
				t.is(Object.hasOwn(getTableRowsRO, 'pagination'), true);
				t.is(getTableRowsRO.rows.length, 1);
				t.is(Object.keys(getTableRowsRO.rows[0]).length, 5);
				t.is(getTableRowsRO.rows[0].id, 38);
				t.is(getTableRowsRO.pagination.currentPage, 2);
				t.is(getTableRowsRO.pagination.perPage, 2);

				t.is(typeof getTableRowsRO.primaryColumns, 'object');
				t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'column_name'), true);
				t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'data_type'), true);
			} catch (e) {
				console.error(e);
				throw e;
			}
		},
	);

	test.serial(
		`${currentTest} with search, with pagination, with sorting and with filtering
	should return all found rows with search, pagination: page=1, perPage=2 and DESC sorting and filtering`,
		async (t) => {
			try {
				const connectionToTestDB = engine.connection(getTestData(mockFactory));
				const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
				const { testTableName, testTableColumnName } = await engine.createTestTable(connectionToTestDB);

				testTables.push(testTableName);

				const createConnectionResponse = await request(app.getHttpServer())
					.post('/connection')
					.send(connectionToTestDB)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				const createConnectionRO = JSON.parse(createConnectionResponse.text);
				t.is(createConnectionResponse.status, 201);

				const createTableSettingsDTO = mockFactory.generateTableSettings(
					createConnectionRO.id,
					testTableName,
					[testTableColumnName],
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
				);

				const createPersonalTableSettingsDTO = mockFactory.generatePersonalTableSettingsDto(
					undefined,
					3,
					QueryOrderingEnum.DESC,
					'id',
				);

				const createPersonalTableSettingsResponse = await request(app.getHttpServer())
					.put(`/settings/personal/${createConnectionRO.id}`)
					.query({ tableName: testTableName })
					.send(createPersonalTableSettingsDTO)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');

				t.is(createPersonalTableSettingsResponse.status, 200);

				const createTableSettingsResponse = await request(app.getHttpServer())
					.post(`/settings?connectionId=${createConnectionRO.id}&tableName=${testTableName}`)
					.send(createTableSettingsDTO)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				t.is(createTableSettingsResponse.status, 201);

				const fieldname = 'id';
				const fieldvalue = '45';

				const getTableRowsResponse = await request(app.getHttpServer())
					.get(
						`/table/rows/${createConnectionRO.id}?tableName=${testTableName}&search=${testSearchedUserName}&page=1&perPage=2&f_${fieldname}__lt=${fieldvalue}`,
					)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				t.is(getTableRowsResponse.status, 200);

				const getTableRowsRO = JSON.parse(getTableRowsResponse.text);
				t.is(typeof getTableRowsRO, 'object');
				t.is(Object.hasOwn(getTableRowsRO, 'rows'), true);
				t.is(Object.hasOwn(getTableRowsRO, 'primaryColumns'), true);
				t.is(Object.hasOwn(getTableRowsRO, 'pagination'), true);
				t.is(getTableRowsRO.rows.length, 2);
				t.is(Object.keys(getTableRowsRO.rows[1]).length, 5);

				t.is(getTableRowsRO.rows[0][testTableColumnName], testSearchedUserName);
				t.is(getTableRowsRO.rows[0].id, 38);
				t.is(getTableRowsRO.rows[1][testTableColumnName], testSearchedUserName);
				t.is(getTableRowsRO.rows[1].id, 22);

				t.is(getTableRowsRO.pagination.currentPage, 1);
				t.is(getTableRowsRO.pagination.perPage, 2);

				t.is(typeof getTableRowsRO.primaryColumns, 'object');
				t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'column_name'), true);
				t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'data_type'), true);
			} catch (e) {
				console.error(e);
				throw e;
			}
		},
	);

	test.serial(
		`${currentTest} with search, with pagination, with sorting and with filtering
	should return all found rows with search, pagination: page=1, perPage=10 and DESC sorting and filtering'`,
		async (t) => {
			try {
				const connectionToTestDB = engine.connection(getTestData(mockFactory));
				const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
				const { testTableName, testTableColumnName } = await engine.createTestTable(connectionToTestDB);

				testTables.push(testTableName);

				const createConnectionResponse = await request(app.getHttpServer())
					.post('/connection')
					.send(connectionToTestDB)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				const createConnectionRO = JSON.parse(createConnectionResponse.text);
				t.is(createConnectionResponse.status, 201);

				const createTableSettingsDTO = mockFactory.generateTableSettings(
					createConnectionRO.id,
					testTableName,
					[testTableColumnName],
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
				);

				const createPersonalTableSettingsDTO = mockFactory.generatePersonalTableSettingsDto(
					undefined,
					3,
					QueryOrderingEnum.DESC,
					'id',
				);

				const createPersonalTableSettingsResponse = await request(app.getHttpServer())
					.put(`/settings/personal/${createConnectionRO.id}`)
					.query({ tableName: testTableName })
					.send(createPersonalTableSettingsDTO)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');

				t.is(createPersonalTableSettingsResponse.status, 200);

				const createTableSettingsResponse = await request(app.getHttpServer())
					.post(`/settings?connectionId=${createConnectionRO.id}&tableName=${testTableName}`)
					.send(createTableSettingsDTO)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				t.is(createTableSettingsResponse.status, 201);

				const fieldname = 'id';
				const fieldvalue = '41';
				const getTableRowsResponse = await request(app.getHttpServer())
					.get(
						`/table/rows/${createConnectionRO.id}?tableName=${testTableName}&search=${testSearchedUserName}&page=1&perPage=10&f_${fieldname}__lt=${fieldvalue}`,
					)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				t.is(getTableRowsResponse.status, 200);

				const getTableRowsRO = JSON.parse(getTableRowsResponse.text);
				t.is(typeof getTableRowsRO, 'object');
				t.is(Object.hasOwn(getTableRowsRO, 'rows'), true);
				t.is(Object.hasOwn(getTableRowsRO, 'primaryColumns'), true);
				t.is(Object.hasOwn(getTableRowsRO, 'pagination'), true);
				t.is(getTableRowsRO.rows.length, 3);
				t.is(Object.keys(getTableRowsRO.rows[1]).length, 5);

				t.is(getTableRowsRO.rows[0][testTableColumnName], testSearchedUserName);
				t.is(getTableRowsRO.rows[0].id, 38);
				t.is(getTableRowsRO.rows[1][testTableColumnName], testSearchedUserName);
				t.is(getTableRowsRO.rows[1].id, 22);
				t.is(getTableRowsRO.rows[2][testTableColumnName], testSearchedUserName);
				t.is(getTableRowsRO.rows[2].id, 1);

				t.is(getTableRowsRO.pagination.currentPage, 1);
				t.is(getTableRowsRO.pagination.perPage, 10);

				t.is(typeof getTableRowsRO.primaryColumns, 'object');
				t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'column_name'), true);
				t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'data_type'), true);
			} catch (e) {
				console.error(e);
				throw e;
			}
		},
	);

	test.serial(
		`${currentTest} with search, with pagination, with sorting and with filtering
	should return all found rows with search, pagination: page=2, perPage=2 and DESC sorting and filtering`,
		async (t) => {
			try {
				const connectionToTestDB = engine.connection(getTestData(mockFactory));
				const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
				const { testTableName, testTableColumnName } = await engine.createTestTable(connectionToTestDB);

				testTables.push(testTableName);

				const createConnectionResponse = await request(app.getHttpServer())
					.post('/connection')
					.send(connectionToTestDB)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				const createConnectionRO = JSON.parse(createConnectionResponse.text);
				t.is(createConnectionResponse.status, 201);

				const createTableSettingsDTO = mockFactory.generateTableSettings(
					createConnectionRO.id,
					testTableName,
					[testTableColumnName],
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
				);

				const createPersonalTableSettingsDTO = mockFactory.generatePersonalTableSettingsDto(
					undefined,
					3,
					QueryOrderingEnum.DESC,
					'id',
				);

				const createPersonalTableSettingsResponse = await request(app.getHttpServer())
					.put(`/settings/personal/${createConnectionRO.id}`)
					.query({ tableName: testTableName })
					.send(createPersonalTableSettingsDTO)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');

				t.is(createPersonalTableSettingsResponse.status, 200);

				const createTableSettingsResponse = await request(app.getHttpServer())
					.post(`/settings?connectionId=${createConnectionRO.id}&tableName=${testTableName}`)
					.send(createTableSettingsDTO)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				t.is(createTableSettingsResponse.status, 201);

				const fieldname = 'id';
				const fieldvalue = '41';
				const getTableRowsResponse = await request(app.getHttpServer())
					.get(
						`/table/rows/${createConnectionRO.id}?tableName=${testTableName}&search=${testSearchedUserName}&page=2&perPage=2&f_${fieldname}__lt=${fieldvalue}`,
					)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				t.is(getTableRowsResponse.status, 200);

				const getTableRowsRO = JSON.parse(getTableRowsResponse.text);
				t.is(typeof getTableRowsRO, 'object');
				t.is(Object.hasOwn(getTableRowsRO, 'rows'), true);
				t.is(Object.hasOwn(getTableRowsRO, 'primaryColumns'), true);
				t.is(Object.hasOwn(getTableRowsRO, 'pagination'), true);
				t.is(getTableRowsRO.rows.length, 1);
				t.is(Object.keys(getTableRowsRO.rows[0]).length, 5);

				t.is(getTableRowsRO.rows[0][testTableColumnName], testSearchedUserName);
				t.is(getTableRowsRO.rows[0].id, 1);

				t.is(getTableRowsRO.pagination.currentPage, 2);
				t.is(getTableRowsRO.pagination.perPage, 2);

				t.is(typeof getTableRowsRO.primaryColumns, 'object');
				t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'column_name'), true);
				t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'data_type'), true);
			} catch (e) {
				console.error(e);
				throw e;
			}
		},
	);

	test.serial(
		`${currentTest} with search, with pagination, with sorting and with filtering
	should return all found rows with search, pagination: page=1, perPage=2 and DESC sorting and with multi filtering`,
		async (t) => {
			try {
				const connectionToTestDB = engine.connection(getTestData(mockFactory));
				const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
				const { testTableName, testTableColumnName } = await engine.createTestTable(connectionToTestDB);

				testTables.push(testTableName);

				const createConnectionResponse = await request(app.getHttpServer())
					.post('/connection')
					.send(connectionToTestDB)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				const createConnectionRO = JSON.parse(createConnectionResponse.text);
				t.is(createConnectionResponse.status, 201);

				const createTableSettingsDTO = mockFactory.generateTableSettings(
					createConnectionRO.id,
					testTableName,
					[testTableColumnName],
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
				);

				const createPersonalTableSettingsDTO = mockFactory.generatePersonalTableSettingsDto(
					undefined,
					3,
					QueryOrderingEnum.DESC,
					'id',
				);

				const createPersonalTableSettingsResponse = await request(app.getHttpServer())
					.put(`/settings/personal/${createConnectionRO.id}`)
					.query({ tableName: testTableName })
					.send(createPersonalTableSettingsDTO)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');

				t.is(createPersonalTableSettingsResponse.status, 200);

				const createTableSettingsResponse = await request(app.getHttpServer())
					.post(`/settings?connectionId=${createConnectionRO.id}&tableName=${testTableName}`)
					.send(createTableSettingsDTO)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				t.is(createTableSettingsResponse.status, 201);

				const fieldname = 'id';
				const fieldGtvalue = '25';
				const fieldLtvalue = '40';

				const getTableRowsResponse = await request(app.getHttpServer())
					.get(
						`/table/rows/${createConnectionRO.id}?tableName=${testTableName}&search=${testSearchedUserName}&page=1&perPage=2&f_${fieldname}__lt=${fieldLtvalue}&f_${fieldname}__gt=${fieldGtvalue}`,
					)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				t.is(getTableRowsResponse.status, 200);

				const getTableRowsRO = JSON.parse(getTableRowsResponse.text);

				t.is(typeof getTableRowsRO, 'object');
				t.is(Object.hasOwn(getTableRowsRO, 'rows'), true);
				t.is(Object.hasOwn(getTableRowsRO, 'primaryColumns'), true);
				t.is(Object.hasOwn(getTableRowsRO, 'pagination'), true);
				t.is(getTableRowsRO.rows.length, engine.rowsOnFirstPageOfSearchWithRange);
				t.is(Object.keys(getTableRowsRO.rows[0]).length, 5);

				t.is(getTableRowsRO.rows[0].id, 38);
				t.is(getTableRowsRO.rows[0][testTableColumnName], testSearchedUserName);

				t.is(getTableRowsRO.pagination.currentPage, 1);
				t.is(getTableRowsRO.pagination.perPage, 2);

				t.is(typeof getTableRowsRO.primaryColumns, 'object');
				t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'column_name'), true);
				t.is(Object.hasOwn(getTableRowsRO.primaryColumns[0], 'data_type'), true);
			} catch (e) {
				console.error(e);
				throw e;
			}
		},
	);

	test.serial(`${currentTest} should throw an exception when connection id is not passed in request`, async (t) => {
		try {
			const connectionToTestDB = engine.connection(getTestData(mockFactory));
			const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
			const { testTableName, testTableColumnName } = await engine.createTestTable(connectionToTestDB);

			testTables.push(testTableName);

			const createConnectionResponse = await request(app.getHttpServer())
				.post('/connection')
				.send(connectionToTestDB)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			const createConnectionRO = JSON.parse(createConnectionResponse.text);
			t.is(createConnectionResponse.status, 201);

			const createTableSettingsDTO = mockFactory.generateTableSettings(
				createConnectionRO.id,
				testTableName,
				[testTableColumnName],
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
			);

			const createPersonalTableSettingsDTO = mockFactory.generatePersonalTableSettingsDto(
				undefined,
				3,
				QueryOrderingEnum.DESC,
				'id',
			);

			const createPersonalTableSettingsResponse = await request(app.getHttpServer())
				.put(`/settings/personal/${createConnectionRO.id}`)
				.query({ tableName: testTableName })
				.send(createPersonalTableSettingsDTO)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');

			t.is(createPersonalTableSettingsResponse.status, 200);

			const createTableSettingsResponse = await request(app.getHttpServer())
				.post(`/settings?connectionId=${createConnectionRO.id}&tableName=${testTableName}`)
				.send(createTableSettingsDTO)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			t.is(createTableSettingsResponse.status, 201);

			const fieldname = 'id';
			const fieldGtvalue = '25';
			const fieldLtvalue = '40';
			createConnectionRO.id = '';
			const getTableRowsResponse = await request(app.getHttpServer())
				.get(
					`/table/rows/${createConnectionRO.id}?tableName=${testTableName}&search=${testSearchedUserName}&page=1&perPage=2&f_${fieldname}__lt=${fieldLtvalue}&f_${fieldname}__gt=${fieldGtvalue}`,
				)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			t.is(getTableRowsResponse.status, 404);
		} catch (e) {
			console.error(e);
			throw e;
		}
	});

	test.serial(
		`${currentTest} should throw an exception when connection id passed in request is incorrect`,
		async (t) => {
			try {
				const connectionToTestDB = engine.connection(getTestData(mockFactory));
				const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
				const { testTableName, testTableColumnName } = await engine.createTestTable(connectionToTestDB);

				testTables.push(testTableName);

				const createConnectionResponse = await request(app.getHttpServer())
					.post('/connection')
					.send(connectionToTestDB)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				const createConnectionRO = JSON.parse(createConnectionResponse.text);
				t.is(createConnectionResponse.status, 201);

				const createTableSettingsDTO = mockFactory.generateTableSettings(
					createConnectionRO.id,
					testTableName,
					[testTableColumnName],
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
				);

				const createPersonalTableSettingsDTO = mockFactory.generatePersonalTableSettingsDto(
					undefined,
					3,
					QueryOrderingEnum.DESC,
					'id',
				);

				const createPersonalTableSettingsResponse = await request(app.getHttpServer())
					.put(`/settings/personal/${createConnectionRO.id}`)
					.query({ tableName: testTableName })
					.send(createPersonalTableSettingsDTO)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');

				t.is(createPersonalTableSettingsResponse.status, 200);

				const createTableSettingsResponse = await request(app.getHttpServer())
					.post(`/settings?connectionId=${createConnectionRO.id}&tableName=${testTableName}`)
					.send(createTableSettingsDTO)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				t.is(createTableSettingsResponse.status, 201);

				const fieldname = 'id';
				const fieldGtvalue = '25';
				const fieldLtvalue = '40';

				createConnectionRO.id = faker.string.uuid();
				const getTableRowsResponse = await request(app.getHttpServer())
					.get(
						`/table/rows/${createConnectionRO.id}?tableName=${testTableName}&search=${testSearchedUserName}&page=1&perPage=2&f_${fieldname}__lt=${fieldLtvalue}&f_${fieldname}__gt=${fieldGtvalue}`,
					)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				t.is(getTableRowsResponse.status, 403);

				const { message } = JSON.parse(getTableRowsResponse.text);

				t.is(message, Messages.DONT_HAVE_PERMISSIONS);
			} catch (e) {
				console.error(e);
				throw e;
			}
		},
	);

	test.serial(`${currentTest} should throw an exception when table name passed in request is incorrect`, async (t) => {
		try {
			const connectionToTestDB = engine.connection(getTestData(mockFactory));
			const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
			const { testTableName, testTableColumnName } = await engine.createTestTable(connectionToTestDB);

			testTables.push(testTableName);

			const createConnectionResponse = await request(app.getHttpServer())
				.post('/connection')
				.send(connectionToTestDB)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			const createConnectionRO = JSON.parse(createConnectionResponse.text);
			t.is(createConnectionResponse.status, 201);

			const createTableSettingsDTO = mockFactory.generateTableSettings(
				createConnectionRO.id,
				testTableName,
				[testTableColumnName],
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
			);

			const createPersonalTableSettingsDTO = mockFactory.generatePersonalTableSettingsDto(
				undefined,
				3,
				QueryOrderingEnum.DESC,
				'id',
			);

			const createPersonalTableSettingsResponse = await request(app.getHttpServer())
				.put(`/settings/personal/${createConnectionRO.id}`)
				.query({ tableName: testTableName })
				.send(createPersonalTableSettingsDTO)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');

			t.is(createPersonalTableSettingsResponse.status, 200);

			const createTableSettingsResponse = await request(app.getHttpServer())
				.post(`/settings?connectionId=${createConnectionRO.id}&tableName=${testTableName}`)
				.send(createTableSettingsDTO)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			t.is(createTableSettingsResponse.status, 201);

			const fieldname = 'id';
			const fieldGtvalue = '25';
			const fieldLtvalue = '40';

			const fakeTableName = `${faker.lorem.words(1)}_${faker.string.uuid()}`;
			const getTableRowsResponse = await request(app.getHttpServer())
				.get(
					`/table/rows/${createConnectionRO.id}?tableName=${fakeTableName}&search=${testSearchedUserName}&page=1&perPage=2&f_${fieldname}__lt=${fieldLtvalue}&f_${fieldname}__gt=${fieldGtvalue}`,
				)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			t.is(getTableRowsResponse.status, 400);

			const { message } = JSON.parse(getTableRowsResponse.text);

			t.is(message, Messages.TABLE_NOT_FOUND);
		} catch (e) {
			console.error(e);
			throw e;
		}
	});

	test.serial(
		`${currentTest} should return an array with searched fields when filtered name passed in request is incorrect`,
		async (t) => {
			try {
				const connectionToTestDB = engine.connection(getTestData(mockFactory));
				const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
				const { testTableName, testTableColumnName } = await engine.createTestTable(connectionToTestDB);

				testTables.push(testTableName);

				const createConnectionResponse = await request(app.getHttpServer())
					.post('/connection')
					.send(connectionToTestDB)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				const createConnectionRO = JSON.parse(createConnectionResponse.text);
				t.is(createConnectionResponse.status, 201);

				const createTableSettingsDTO = mockFactory.generateTableSettings(
					createConnectionRO.id,
					testTableName,
					[testTableColumnName],
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
				);

				const createPersonalTableSettingsDTO = mockFactory.generatePersonalTableSettingsDto(
					undefined,
					3,
					QueryOrderingEnum.DESC,
					'id',
				);

				const createPersonalTableSettingsResponse = await request(app.getHttpServer())
					.put(`/settings/personal/${createConnectionRO.id}`)
					.query({ tableName: testTableName })
					.send(createPersonalTableSettingsDTO)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');

				t.is(createPersonalTableSettingsResponse.status, 200);

				const createTableSettingsResponse = await request(app.getHttpServer())
					.post(`/settings?connectionId=${createConnectionRO.id}&tableName=${testTableName}`)
					.send(createTableSettingsDTO)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				t.is(createTableSettingsResponse.status, 201);

				const fieldname = faker.lorem.words(1);
				const fieldGtvalue = '25';
				const fieldLtvalue = '40';

				const getTableRowsResponse = await request(app.getHttpServer())
					.get(
						`/table/rows/${createConnectionRO.id}?tableName=${testTableName}&search=${testSearchedUserName}&page=1&perPage=2&f_${fieldname}__lt=${fieldLtvalue}&f_${fieldname}__gt=${fieldGtvalue}`,
					)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				t.is(getTableRowsResponse.status, 200);

				const getTablesRO = JSON.parse(getTableRowsResponse.text);
				t.is(getTablesRO.rows.length, 2);
				t.is(getTablesRO.rows[0][testTableColumnName], testSearchedUserName);
				t.is(getTablesRO.rows[1][testTableColumnName], testSearchedUserName);
				t.is(Object.hasOwn(getTablesRO, 'primaryColumns'), true);
				t.is(Object.hasOwn(getTablesRO, 'pagination'), true);
			} catch (e) {
				console.error(e);
				throw e;
			}
		},
	);

	currentTest = 'GET /table/structure/:slug';
	test.serial(`${currentTest} should return table structure`, async (t) => {
		const connectionToTestDB = engine.connection(getTestData(mockFactory));
		const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
		const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
			await engine.createTestTable(connectionToTestDB);

		testTables.push(testTableName);

		const createConnectionResponse = await request(app.getHttpServer())
			.post('/connection')
			.send(connectionToTestDB)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		const createConnectionRO = JSON.parse(createConnectionResponse.text);
		t.is(createConnectionResponse.status, 201);

		const getTableStructure = await request(app.getHttpServer())
			.get(`/table/structure/${createConnectionRO.id}?tableName=${testTableName}`)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		t.is(getTableStructure.status, 200);
		const getTableStructureRO = JSON.parse(getTableStructure.text);

		t.is(typeof getTableStructureRO, 'object');
		t.is(typeof getTableStructureRO.structure, 'object');
		t.is(getTableStructureRO.structure.length, 5);

		for (const element of getTableStructureRO.structure) {
			t.is(Object.hasOwn(element, 'column_name'), true);
			t.is(Object.hasOwn(element, 'column_default'), true);
			t.is(Object.hasOwn(element, 'data_type'), true);
			t.is(Object.hasOwn(element, 'isExcluded'), true);
			t.is(Object.hasOwn(element, 'isSearched'), true);
		}

		t.is(Object.hasOwn(getTableStructureRO, 'primaryColumns'), true);
		t.is(Object.hasOwn(getTableStructureRO, 'foreignKeys'), true);

		for (const element of getTableStructureRO.primaryColumns) {
			t.is(Object.hasOwn(element, 'column_name'), true);
			t.is(Object.hasOwn(element, 'data_type'), true);
		}

		for (const element of getTableStructureRO.foreignKeys) {
			t.is(Object.hasOwn(element, 'referenced_column_name'), true);
			t.is(Object.hasOwn(element, 'referenced_table_name'), true);
			t.is(Object.hasOwn(element, 'constraint_name'), true);
			t.is(Object.hasOwn(element, 'column_name'), true);
		}
	});

	test.serial(`${currentTest} should throw an exception whe connection id not passed in request`, async (t) => {
		const connectionToTestDB = engine.connection(getTestData(mockFactory));
		const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
		const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
			await engine.createTestTable(connectionToTestDB);

		testTables.push(testTableName);

		const createConnectionResponse = await request(app.getHttpServer())
			.post('/connection')
			.send(connectionToTestDB)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		const createConnectionRO = JSON.parse(createConnectionResponse.text);
		t.is(createConnectionResponse.status, 201);
		createConnectionRO.id = '';
		const getTableStructure = await request(app.getHttpServer())
			.get(`/table/structure/${createConnectionRO.id}?tableName=${testTableName}`)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		t.is(getTableStructure.status, 404);
	});

	test.serial(
		`${currentTest} should throw an exception whe connection id passed in request id incorrect`,
		async (t) => {
			const connectionToTestDB = engine.connection(getTestData(mockFactory));
			const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
			const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
				await engine.createTestTable(connectionToTestDB);

			testTables.push(testTableName);

			const createConnectionResponse = await request(app.getHttpServer())
				.post('/connection')
				.send(connectionToTestDB)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			const createConnectionRO = JSON.parse(createConnectionResponse.text);
			t.is(createConnectionResponse.status, 201);

			createConnectionRO.id = faker.string.uuid();
			const getTableStructure = await request(app.getHttpServer())
				.get(`/table/structure/${createConnectionRO.id}?tableName=${testTableName}`)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			t.is(getTableStructure.status, 403);
			const { message } = JSON.parse(getTableStructure.text);
			t.is(message, Messages.DONT_HAVE_PERMISSIONS);
		},
	);

	test.serial(`${currentTest}should throw an exception when tableName not passed in request`, async (t) => {
		const connectionToTestDB = engine.connection(getTestData(mockFactory));
		const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
		const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
			await engine.createTestTable(connectionToTestDB);

		testTables.push(testTableName);

		const createConnectionResponse = await request(app.getHttpServer())
			.post('/connection')
			.send(connectionToTestDB)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		const createConnectionRO = JSON.parse(createConnectionResponse.text);
		t.is(createConnectionResponse.status, 201);
		const tableName = '';
		const getTableStructure = await request(app.getHttpServer())
			.get(`/table/structure/${createConnectionRO.id}?tableName=${tableName}`)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		t.is(getTableStructure.status, 400);
		const { message } = JSON.parse(getTableStructure.text);
		t.is(message, Messages.TABLE_NAME_MISSING);
	});

	test.serial(`${currentTest} should throw an exception when tableName passed in request is incorrect`, async (t) => {
		const connectionToTestDB = engine.connection(getTestData(mockFactory));
		const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
		const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
			await engine.createTestTable(connectionToTestDB);

		testTables.push(testTableName);

		const createConnectionResponse = await request(app.getHttpServer())
			.post('/connection')
			.send(connectionToTestDB)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		const createConnectionRO = JSON.parse(createConnectionResponse.text);
		t.is(createConnectionResponse.status, 201);
		const tableName = faker.lorem.words(1);
		const getTableStructure = await request(app.getHttpServer())
			.get(`/table/structure/${createConnectionRO.id}?tableName=${tableName}`)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		t.is(getTableStructure.status, 400);
		const { message } = JSON.parse(getTableStructure.text);
		t.is(message, Messages.TABLE_NOT_FOUND);
	});

	if (engine.hasNoCacheStructureTests) {
		currentTest = 'GET /table/structure/no-cache/:slug';
		test.serial(`${currentTest} should return table structure without using cache`, async (t) => {
			const connectionToTestDB = engine.connection(getTestData(mockFactory));
			const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
			const { testTableName } = await engine.createTestTable(connectionToTestDB);

			testTables.push(testTableName);

			const createConnectionResponse = await request(app.getHttpServer())
				.post('/connection')
				.send(connectionToTestDB)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			const createConnectionRO = JSON.parse(createConnectionResponse.text);
			t.is(createConnectionResponse.status, 201);

			const getTableStructure = await request(app.getHttpServer())
				.get(`/table/structure/no-cache/${createConnectionRO.id}?tableName=${testTableName}`)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			t.is(getTableStructure.status, 200);
			const getTableStructureRO = JSON.parse(getTableStructure.text);

			t.is(typeof getTableStructureRO, 'object');
			t.is(typeof getTableStructureRO.structure, 'object');
			t.is(getTableStructureRO.structure.length, 5);

			for (const element of getTableStructureRO.structure) {
				t.is(Object.hasOwn(element, 'column_name'), true);
				t.is(Object.hasOwn(element, 'column_default'), true);
				t.is(Object.hasOwn(element, 'data_type'), true);
				t.is(Object.hasOwn(element, 'isExcluded'), true);
				t.is(Object.hasOwn(element, 'isSearched'), true);
			}

			t.is(Object.hasOwn(getTableStructureRO, 'primaryColumns'), true);
			t.is(Object.hasOwn(getTableStructureRO, 'foreignKeys'), true);

			for (const element of getTableStructureRO.primaryColumns) {
				t.is(Object.hasOwn(element, 'column_name'), true);
				t.is(Object.hasOwn(element, 'data_type'), true);
			}

			for (const element of getTableStructureRO.foreignKeys) {
				t.is(Object.hasOwn(element, 'referenced_column_name'), true);
				t.is(Object.hasOwn(element, 'referenced_table_name'), true);
				t.is(Object.hasOwn(element, 'constraint_name'), true);
				t.is(Object.hasOwn(element, 'column_name'), true);
			}
		});

		test.serial(
			`${currentTest} should return the same payload shape as cached endpoint for the same table`,
			async (t) => {
				const connectionToTestDB = engine.connection(getTestData(mockFactory));
				const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
				const { testTableName } = await engine.createTestTable(connectionToTestDB);

				testTables.push(testTableName);

				const createConnectionResponse = await request(app.getHttpServer())
					.post('/connection')
					.send(connectionToTestDB)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				const createConnectionRO = JSON.parse(createConnectionResponse.text);
				t.is(createConnectionResponse.status, 201);

				const cachedResponse = await request(app.getHttpServer())
					.get(`/table/structure/${createConnectionRO.id}?tableName=${testTableName}`)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');

				const noCacheResponse = await request(app.getHttpServer())
					.get(`/table/structure/no-cache/${createConnectionRO.id}?tableName=${testTableName}`)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');

				t.is(cachedResponse.status, 200);
				t.is(noCacheResponse.status, 200);

				const cachedRO = JSON.parse(cachedResponse.text);
				const noCacheRO = JSON.parse(noCacheResponse.text);

				t.deepEqual(
					noCacheRO.structure.map((column) => column.column_name).sort(),
					cachedRO.structure.map((column) => column.column_name).sort(),
				);
				t.is(noCacheRO.structure.length, cachedRO.structure.length);
				t.deepEqual(Object.keys(noCacheRO).sort(), Object.keys(cachedRO).sort());
			},
		);

		test.serial(`${currentTest} should reject access when connection id is not passed in request`, async (t) => {
			const connectionToTestDB = engine.connection(getTestData(mockFactory));
			const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
			const { testTableName } = await engine.createTestTable(connectionToTestDB);

			testTables.push(testTableName);

			const createConnectionResponse = await request(app.getHttpServer())
				.post('/connection')
				.send(connectionToTestDB)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			const createConnectionRO = JSON.parse(createConnectionResponse.text);
			t.is(createConnectionResponse.status, 201);
			createConnectionRO.id = '';
			const getTableStructure = await request(app.getHttpServer())
				.get(`/table/structure/no-cache/${createConnectionRO.id}?tableName=${testTableName}`)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			t.is(getTableStructure.status, 403);
			const { message } = JSON.parse(getTableStructure.text);
			t.is(message, Messages.DONT_HAVE_PERMISSIONS);
		});

		test.serial(`${currentTest} should return 403 when connection id is incorrect`, async (t) => {
			const connectionToTestDB = engine.connection(getTestData(mockFactory));
			const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
			const { testTableName } = await engine.createTestTable(connectionToTestDB);

			testTables.push(testTableName);

			const createConnectionResponse = await request(app.getHttpServer())
				.post('/connection')
				.send(connectionToTestDB)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			const createConnectionRO = JSON.parse(createConnectionResponse.text);
			t.is(createConnectionResponse.status, 201);

			createConnectionRO.id = faker.string.uuid();
			const getTableStructure = await request(app.getHttpServer())
				.get(`/table/structure/no-cache/${createConnectionRO.id}?tableName=${testTableName}`)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			t.is(getTableStructure.status, 403);
			const { message } = JSON.parse(getTableStructure.text);
			t.is(message, Messages.DONT_HAVE_PERMISSIONS);
		});

		test.serial(`${currentTest} should throw an exception when tableName is not passed in request`, async (t) => {
			const connectionToTestDB = engine.connection(getTestData(mockFactory));
			const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
			const { testTableName } = await engine.createTestTable(connectionToTestDB);

			testTables.push(testTableName);

			const createConnectionResponse = await request(app.getHttpServer())
				.post('/connection')
				.send(connectionToTestDB)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			const createConnectionRO = JSON.parse(createConnectionResponse.text);
			t.is(createConnectionResponse.status, 201);
			const tableName = '';
			const getTableStructure = await request(app.getHttpServer())
				.get(`/table/structure/no-cache/${createConnectionRO.id}?tableName=${tableName}`)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			t.is(getTableStructure.status, 400);
			const { message } = JSON.parse(getTableStructure.text);
			t.is(message, Messages.TABLE_NAME_MISSING);
		});

		test.serial(`${currentTest} should throw an exception when tableName is incorrect`, async (t) => {
			const connectionToTestDB = engine.connection(getTestData(mockFactory));
			const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
			const { testTableName } = await engine.createTestTable(connectionToTestDB);

			testTables.push(testTableName);

			const createConnectionResponse = await request(app.getHttpServer())
				.post('/connection')
				.send(connectionToTestDB)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			const createConnectionRO = JSON.parse(createConnectionResponse.text);
			t.is(createConnectionResponse.status, 201);
			const tableName = faker.lorem.words(1);
			const getTableStructure = await request(app.getHttpServer())
				.get(`/table/structure/no-cache/${createConnectionRO.id}?tableName=${tableName}`)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			t.is(getTableStructure.status, 400);
			const { message } = JSON.parse(getTableStructure.text);
			t.is(message, Messages.TABLE_NOT_FOUND);
		});
	}

	currentTest = 'POST /table/row/:slug';

	test.serial(`${currentTest} should add row in table and return result`, async (t) => {
		const connectionToTestDB = engine.connection(getTestData(mockFactory));
		const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
		const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
			await engine.createTestTable(connectionToTestDB);

		testTables.push(testTableName);

		const createConnectionResponse = await request(app.getHttpServer())
			.post('/connection')
			.send(connectionToTestDB)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		const createConnectionRO = JSON.parse(createConnectionResponse.text);
		t.is(createConnectionResponse.status, 201);

		const fakeName = faker.person.firstName();
		const fakeMail = faker.internet.email();

		const row = {
			[testTableColumnName]: fakeName,
			[testTableSecondColumnName]: fakeMail,
		};

		const addRowInTableResponse = await request(app.getHttpServer())
			.post(`/table/row/${createConnectionRO.id}?tableName=${testTableName}`)
			.send(JSON.stringify(row))
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');

		const addRowInTableRO = JSON.parse(addRowInTableResponse.text);
		t.is(addRowInTableResponse.status, 201);

		t.is(Object.hasOwn(addRowInTableRO, 'row'), true);
		t.is(Object.hasOwn(addRowInTableRO, 'structure'), true);
		t.is(Object.hasOwn(addRowInTableRO, 'foreignKeys'), true);
		t.is(Object.hasOwn(addRowInTableRO, 'primaryColumns'), true);
		t.is(Object.hasOwn(addRowInTableRO, 'readonly_fields'), true);
		t.is(addRowInTableRO.row[testTableColumnName], row[testTableColumnName]);
		t.is(addRowInTableRO.row[testTableSecondColumnName], row[testTableSecondColumnName]);

		//checking that the line was added
		const getTableRowsResponse = await request(app.getHttpServer())
			.get(`/table/rows/${createConnectionRO.id}?tableName=${testTableName}&page=1&perPage=50`)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		t.is(getTableRowsResponse.status, 200);

		const getTableRowsRO = JSON.parse(getTableRowsResponse.text);

		t.is(Object.hasOwn(getTableRowsRO, 'rows'), true);
		t.is(Object.hasOwn(getTableRowsRO, 'primaryColumns'), true);
		t.is(Object.hasOwn(getTableRowsRO, 'pagination'), true);

		const { rows, primaryColumns, pagination } = getTableRowsRO;

		t.is(rows.length, 43);
		t.is(rows[42][testTableColumnName], row[testTableColumnName]);
		t.is(rows[42][testTableSecondColumnName], row[testTableSecondColumnName]);
		t.is(rows[42].id, rows[41].id + 1);

		// check that rows adding was logged

		const getLogsResponse = await request(app.getHttpServer())
			.get(`/logs/${createConnectionRO.id}?page=1&perPage=50`)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');

		t.is(getLogsResponse.status, 200);
		const getLogsRO = JSON.parse(getLogsResponse.text);
		t.is(Object.hasOwn(getLogsRO, 'logs'), true);
		t.is(Object.hasOwn(getLogsRO, 'pagination'), true);
		t.is(getLogsRO.logs.length > 0, true);
		const addRowLogIndex = getLogsRO.logs.findIndex((log) => log.operationType === 'addRow');
		t.is(Object.hasOwn(getLogsRO.logs[addRowLogIndex], 'affected_primary_key'), true);
		t.is(typeof getLogsRO.logs[addRowLogIndex].affected_primary_key, 'object');
		t.is(Object.hasOwn(getLogsRO.logs[addRowLogIndex].affected_primary_key, 'id'), true);
		t.is(getLogsRO.logs[addRowLogIndex].affected_primary_key.id, 43);
	});

	test.serial(`${currentTest} should throw an exception when connection id is not passed in request`, async (t) => {
		const connectionToTestDB = engine.connection(getTestData(mockFactory));
		const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
		const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
			await engine.createTestTable(connectionToTestDB);

		testTables.push(testTableName);

		const createConnectionResponse = await request(app.getHttpServer())
			.post('/connection')
			.send(connectionToTestDB)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		const createConnectionRO = JSON.parse(createConnectionResponse.text);
		t.is(createConnectionResponse.status, 201);

		const fakeName = faker.person.firstName();
		const fakeMail = faker.internet.email();

		const row = {
			id: 999,
			[testTableColumnName]: fakeName,
			[testTableSecondColumnName]: fakeMail,
		};
		const fakeConnectionId = '';
		const addRowInTableResponse = await request(app.getHttpServer())
			.post(`/table/row/${fakeConnectionId}?tableName=${testTableName}`)
			.send(JSON.stringify(row))
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');

		t.is(addRowInTableResponse.status, 404);

		//check that the line was not added
		const getTableRowsResponse = await request(app.getHttpServer())
			.get(`/table/rows/${createConnectionRO.id}?tableName=${testTableName}&page=1&perPage=50`)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		t.is(getTableRowsResponse.status, 200);

		const getTableRowsRO = JSON.parse(getTableRowsResponse.text);

		t.is(Object.hasOwn(getTableRowsRO, 'rows'), true);
		t.is(Object.hasOwn(getTableRowsRO, 'primaryColumns'), true);
		t.is(Object.hasOwn(getTableRowsRO, 'pagination'), true);

		const { rows, primaryColumns, pagination } = getTableRowsRO;

		t.is(rows.length, 42);
	});

	test.serial(`${currentTest} should throw an exception when table name is not passed in request`, async (t) => {
		const connectionToTestDB = engine.connection(getTestData(mockFactory));
		const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
		const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
			await engine.createTestTable(connectionToTestDB);

		testTables.push(testTableName);

		const createConnectionResponse = await request(app.getHttpServer())
			.post('/connection')
			.send(connectionToTestDB)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		const createConnectionRO = JSON.parse(createConnectionResponse.text);
		t.is(createConnectionResponse.status, 201);

		const fakeName = faker.person.firstName();
		const fakeMail = faker.internet.email();

		const row = {
			id: 999,
			[testTableColumnName]: fakeName,
			[testTableSecondColumnName]: fakeMail,
		};

		const addRowInTableResponse = await request(app.getHttpServer())
			.post(`/table/row/${createConnectionRO.id}?tableName=`)
			.send(JSON.stringify(row))
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');

		t.is(addRowInTableResponse.status, 400);
		const { message } = JSON.parse(addRowInTableResponse.text);

		t.is(message, Messages.TABLE_NAME_MISSING);

		//check that the line was not added
		const getTableRowsResponse = await request(app.getHttpServer())
			.get(`/table/rows/${createConnectionRO.id}?tableName=${testTableName}&page=1&perPage=50`)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		t.is(getTableRowsResponse.status, 200);

		const getTableRowsRO = JSON.parse(getTableRowsResponse.text);

		t.is(Object.hasOwn(getTableRowsRO, 'rows'), true);
		t.is(Object.hasOwn(getTableRowsRO, 'primaryColumns'), true);
		t.is(Object.hasOwn(getTableRowsRO, 'pagination'), true);

		const { rows, primaryColumns, pagination } = getTableRowsRO;

		t.is(rows.length, 42);
	});

	test.serial(`${currentTest} should throw an exception when row is not passed in request`, async (t) => {
		const connectionToTestDB = engine.connection(getTestData(mockFactory));
		const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
		const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
			await engine.createTestTable(connectionToTestDB);

		testTables.push(testTableName);

		const createConnectionResponse = await request(app.getHttpServer())
			.post('/connection')
			.send(connectionToTestDB)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		const createConnectionRO = JSON.parse(createConnectionResponse.text);
		t.is(createConnectionResponse.status, 201);

		const addRowInTableResponse = await request(app.getHttpServer())
			.post(`/table/row/${createConnectionRO.id}?tableName=${testTableName}`)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');

		t.is(addRowInTableResponse.status, 400);
		const { message } = JSON.parse(addRowInTableResponse.text);

		t.is(message, Messages.PARAMETER_MISSING);

		//check that the line was not added
		const getTableRowsResponse = await request(app.getHttpServer())
			.get(`/table/rows/${createConnectionRO.id}?tableName=${testTableName}&page=1&perPage=50`)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		t.is(getTableRowsResponse.status, 200);

		const getTableRowsRO = JSON.parse(getTableRowsResponse.text);

		t.is(Object.hasOwn(getTableRowsRO, 'rows'), true);
		t.is(Object.hasOwn(getTableRowsRO, 'primaryColumns'), true);
		t.is(Object.hasOwn(getTableRowsRO, 'pagination'), true);

		const { rows, primaryColumns, pagination } = getTableRowsRO;

		t.is(rows.length, 42);
	});

	test.serial(`${currentTest} should throw an exception when table name passed in request is incorrect`, async (t) => {
		const connectionToTestDB = engine.connection(getTestData(mockFactory));
		const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
		const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
			await engine.createTestTable(connectionToTestDB);

		testTables.push(testTableName);

		const createConnectionResponse = await request(app.getHttpServer())
			.post('/connection')
			.send(connectionToTestDB)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		const createConnectionRO = JSON.parse(createConnectionResponse.text);
		t.is(createConnectionResponse.status, 201);

		const fakeName = faker.person.firstName();
		const fakeMail = faker.internet.email();

		const row = {
			id: 999,
			[testTableColumnName]: fakeName,
			[testTableSecondColumnName]: fakeMail,
		};

		const fakeTableName = `${faker.lorem.words(1)}_${faker.string.uuid()}`;
		const addRowInTableResponse = await request(app.getHttpServer())
			.post(`/table/row/${createConnectionRO.id}?tableName=${fakeTableName}`)
			.send(JSON.stringify(row))
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		t.is(addRowInTableResponse.status, 400);
		const { message } = JSON.parse(addRowInTableResponse.text);

		t.is(message, Messages.TABLE_NOT_FOUND);

		//check that the line was not added
		const getTableRowsResponse = await request(app.getHttpServer())
			.get(`/table/rows/${createConnectionRO.id}?tableName=${testTableName}&page=1&perPage=50`)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		t.is(getTableRowsResponse.status, 200);

		const getTableRowsRO = JSON.parse(getTableRowsResponse.text);

		t.is(Object.hasOwn(getTableRowsRO, 'rows'), true);
		t.is(Object.hasOwn(getTableRowsRO, 'primaryColumns'), true);
		t.is(Object.hasOwn(getTableRowsRO, 'pagination'), true);

		const { rows, primaryColumns, pagination } = getTableRowsRO;

		t.is(rows.length, 42);
	});

	currentTest = 'PUT /table/row/:slug';

	test.serial(`${currentTest} should update row in table and return result`, async (t) => {
		const connectionToTestDB = engine.connection(getTestData(mockFactory));
		const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
		const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
			await engine.createTestTable(connectionToTestDB);

		testTables.push(testTableName);

		const createConnectionResponse = await request(app.getHttpServer())
			.post('/connection')
			.send(connectionToTestDB)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		const createConnectionRO = JSON.parse(createConnectionResponse.text);
		t.is(createConnectionResponse.status, 201);

		const fakeName = faker.person.firstName();
		const fakeMail = faker.internet.email();

		const row = {
			[testTableColumnName]: fakeName,
			[testTableSecondColumnName]: fakeMail,
		};

		const updateRowInTableResponse = await request(app.getHttpServer())
			.put(`/table/row/${createConnectionRO.id}?tableName=${testTableName}&id=1`)
			.send(JSON.stringify(row))
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');

		t.is(updateRowInTableResponse.status, 200);
		const updateRowInTableRO = JSON.parse(updateRowInTableResponse.text);

		t.is(Object.hasOwn(updateRowInTableRO, 'row'), true);
		t.is(Object.hasOwn(updateRowInTableRO, 'structure'), true);
		t.is(Object.hasOwn(updateRowInTableRO, 'foreignKeys'), true);
		t.is(Object.hasOwn(updateRowInTableRO, 'primaryColumns'), true);
		t.is(Object.hasOwn(updateRowInTableRO, 'readonly_fields'), true);
		t.is(updateRowInTableRO.row[testTableColumnName], row[testTableColumnName]);
		t.is(updateRowInTableRO.row[testTableSecondColumnName], row[testTableSecondColumnName]);

		//checking that the line was updated
		const getTableRowsResponse = await request(app.getHttpServer())
			.get(`/table/rows/${createConnectionRO.id}?tableName=${testTableName}&page=1&perPage=50`)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		t.is(getTableRowsResponse.status, 200);

		const getTableRowsRO = JSON.parse(getTableRowsResponse.text);

		t.is(Object.hasOwn(getTableRowsRO, 'rows'), true);
		t.is(Object.hasOwn(getTableRowsRO, 'primaryColumns'), true);
		t.is(Object.hasOwn(getTableRowsRO, 'pagination'), true);

		const { rows, primaryColumns, pagination } = getTableRowsRO;

		const updateRowIndex = rows.map((row) => row.id).indexOf(1);
		t.is(rows.length, 42);
		t.is(rows[updateRowIndex][testTableColumnName], row[testTableColumnName]);
		t.is(rows[updateRowIndex][testTableSecondColumnName], row[testTableSecondColumnName]);
	});

	test.serial(`${currentTest} should throw an exception when connection id not passed in request`, async (t) => {
		const connectionToTestDB = engine.connection(getTestData(mockFactory));
		const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
		const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
			await engine.createTestTable(connectionToTestDB);

		testTables.push(testTableName);

		const createConnectionResponse = await request(app.getHttpServer())
			.post('/connection')
			.send(connectionToTestDB)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		const createConnectionRO = JSON.parse(createConnectionResponse.text);
		t.is(createConnectionResponse.status, 201);

		const fakeName = faker.person.firstName();
		const fakeMail = faker.internet.email();

		const row = {
			[testTableColumnName]: fakeName,
			[testTableSecondColumnName]: fakeMail,
		};

		createConnectionRO.id = '';
		const updateRowInTableResponse = await request(app.getHttpServer())
			.put(`/table/row/${createConnectionRO.id}?tableName=${testTableName}&id=1`)
			.send(JSON.stringify(row))
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');

		t.is(updateRowInTableResponse.status, 404);
	});

	test.serial(
		`${currentTest} should throw an exception when connection id passed in request is incorrect`,
		async (t) => {
			const connectionToTestDB = engine.connection(getTestData(mockFactory));
			const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
			const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
				await engine.createTestTable(connectionToTestDB);

			testTables.push(testTableName);

			const createConnectionResponse = await request(app.getHttpServer())
				.post('/connection')
				.send(connectionToTestDB)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			const createConnectionRO = JSON.parse(createConnectionResponse.text);

			t.is(createConnectionResponse.status, 201);

			const fakeName = faker.person.firstName();
			const fakeMail = faker.internet.email();

			const row = {
				[testTableColumnName]: fakeName,
				[testTableSecondColumnName]: fakeMail,
			};

			createConnectionRO.id = faker.string.uuid();
			const updateRowInTableResponse = await request(app.getHttpServer())
				.put(`/table/row/${createConnectionRO.id}?tableName=${testTableName}&id=1`)
				.send(JSON.stringify(row))
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');

			t.is(updateRowInTableResponse.status, 403);
			const { message } = JSON.parse(updateRowInTableResponse.text);
			t.is(message, Messages.DONT_HAVE_PERMISSIONS);
		},
	);

	test.serial(`${currentTest} should throw an exception when tableName not passed in request`, async (t) => {
		const connectionToTestDB = engine.connection(getTestData(mockFactory));
		const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
		const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
			await engine.createTestTable(connectionToTestDB);

		testTables.push(testTableName);

		const createConnectionResponse = await request(app.getHttpServer())
			.post('/connection')
			.send(connectionToTestDB)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		const createConnectionRO = JSON.parse(createConnectionResponse.text);
		t.is(createConnectionResponse.status, 201);

		const fakeName = faker.person.firstName();
		const fakeMail = faker.internet.email();

		const row = {
			[testTableColumnName]: fakeName,
			[testTableSecondColumnName]: fakeMail,
		};

		createConnectionRO.id = faker.string.uuid();
		const updateRowInTableResponse = await request(app.getHttpServer())
			.put(`/table/row/${createConnectionRO.id}?tableName=&id=1`)
			.send(JSON.stringify(row))
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');

		t.is(updateRowInTableResponse.status, 400);
		const { message } = JSON.parse(updateRowInTableResponse.text);
		t.is(message, Messages.TABLE_NAME_MISSING);
	});

	test.serial(`${currentTest} should throw an exception when tableName passed in request is incorrect`, async (t) => {
		const connectionToTestDB = engine.connection(getTestData(mockFactory));
		const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
		const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
			await engine.createTestTable(connectionToTestDB);

		testTables.push(testTableName);

		const createConnectionResponse = await request(app.getHttpServer())
			.post('/connection')
			.send(connectionToTestDB)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		const createConnectionRO = JSON.parse(createConnectionResponse.text);
		t.is(createConnectionResponse.status, 201);

		const fakeName = faker.person.firstName();
		const fakeMail = faker.internet.email();

		const row = {
			[testTableColumnName]: fakeName,
			[testTableSecondColumnName]: fakeMail,
		};

		const fakeTableName = faker.string.uuid();
		const updateRowInTableResponse = await request(app.getHttpServer())
			.put(`/table/row/${createConnectionRO.id}?tableName=${fakeTableName}&id=1`)
			.send(JSON.stringify(row))
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');

		t.is(updateRowInTableResponse.status, 400);
		const { message } = JSON.parse(updateRowInTableResponse.text);
		t.is(message, Messages.TABLE_NOT_FOUND);
	});

	test.serial(`${currentTest} should throw an exception when primary key not passed in request`, async (t) => {
		const connectionToTestDB = engine.connection(getTestData(mockFactory));
		const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
		const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
			await engine.createTestTable(connectionToTestDB);

		testTables.push(testTableName);

		const createConnectionResponse = await request(app.getHttpServer())
			.post('/connection')
			.send(connectionToTestDB)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');

		const createConnectionRO = JSON.parse(createConnectionResponse.text);
		t.is(createConnectionResponse.status, 201);
		const fakeName = faker.person.firstName();
		const fakeMail = faker.internet.email();

		const row = {
			[testTableColumnName]: fakeName,
			[testTableSecondColumnName]: fakeMail,
		};

		const updateRowInTableResponse = await request(app.getHttpServer())
			.put(`/table/row/${createConnectionRO.id}?tableName=${testTableName}&`)
			.send(JSON.stringify(row))
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');

		t.is(updateRowInTableResponse.status, 400);
		const { message } = JSON.parse(updateRowInTableResponse.text);
		t.is(message, Messages.PRIMARY_KEY_INVALID);
	});

	test.serial(
		`${currentTest} should throw an exception when primary key passed in request has incorrect field name`,
		async (t) => {
			const connectionToTestDB = engine.connection(getTestData(mockFactory));
			const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
			const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
				await engine.createTestTable(connectionToTestDB);

			testTables.push(testTableName);

			const createConnectionResponse = await request(app.getHttpServer())
				.post('/connection')
				.send(connectionToTestDB)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			const createConnectionRO = JSON.parse(createConnectionResponse.text);
			t.is(createConnectionResponse.status, 201);

			const fakeName = faker.person.firstName();
			const fakeMail = faker.internet.email();

			const row = {
				[testTableColumnName]: fakeName,
				[testTableSecondColumnName]: fakeMail,
			};

			const updateRowInTableResponse = await request(app.getHttpServer())
				.put(`/table/row/${createConnectionRO.id}?tableName=${testTableName}&IncorrectField=1`)
				.send(JSON.stringify(row))
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');

			t.is(updateRowInTableResponse.status, 400);
			const { message } = JSON.parse(updateRowInTableResponse.text);
			t.is(message, Messages.PRIMARY_KEY_INVALID);
		},
	);

	test.serial(
		`${currentTest} should throw an exception when primary key passed in request has incorrect field value`,
		async (t) => {
			const connectionToTestDB = engine.connection(getTestData(mockFactory));
			const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
			const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
				await engine.createTestTable(connectionToTestDB);

			testTables.push(testTableName);

			const createConnectionResponse = await request(app.getHttpServer())
				.post('/connection')
				.send(connectionToTestDB)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			const createConnectionRO = JSON.parse(createConnectionResponse.text);
			t.is(createConnectionResponse.status, 201);

			const fakeName = faker.person.firstName();
			const fakeMail = faker.internet.email();

			const row = {
				[testTableColumnName]: fakeName,
				[testTableSecondColumnName]: fakeMail,
			};

			const updateRowInTableResponse = await request(app.getHttpServer())
				.put(`/table/row/${createConnectionRO.id}?tableName=${testTableName}&id=100000000`)
				.send(JSON.stringify(row))
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');

			t.is(updateRowInTableResponse.status, 400);
			const { message } = JSON.parse(updateRowInTableResponse.text);
			t.is(message, Messages.ROW_PRIMARY_KEY_NOT_FOUND);
		},
	);

	if (engine.hasBulkUpdateTest) {
		currentTest = 'PUT /table/rows/update/:connectionId';

		test.serial(`${currentTest} should update multiple rows and return result`, async (t) => {
			const connectionToTestDB = engine.connection(getTestData(mockFactory));
			const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
			const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
				await engine.createTestTable(connectionToTestDB);

			testTables.push(testTableName);

			const createConnectionResponse = await request(app.getHttpServer())
				.post('/connection')
				.send(connectionToTestDB)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			const createConnectionRO = JSON.parse(createConnectionResponse.text);
			t.is(createConnectionResponse.status, 201);

			const fakeName = faker.person.firstName();
			const fakeMail = faker.internet.email();

			const requestData = {
				primaryKeys: [{ id: 1 }, { id: 2 }],
				newValues: {
					[testTableColumnName]: fakeName,
					[testTableSecondColumnName]: fakeMail,
				},
			};

			const updateRowInTableResponse = await request(app.getHttpServer())
				.put(`/table/rows/update/${createConnectionRO.id}?tableName=${testTableName}`)
				.send(JSON.stringify(requestData))
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');

			const updateRowInTableRO = JSON.parse(updateRowInTableResponse.text);

			t.is(updateRowInTableResponse.status, 200);
			t.is(updateRowInTableRO.success, true);

			// check that the rows were updated
			const firstRowResponse = await request(app.getHttpServer())
				.get(`/table/row/${createConnectionRO.id}?tableName=${testTableName}&id=1`)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');

			const firstRow = JSON.parse(firstRowResponse.text);
			t.is(firstRowResponse.status, 200);
			t.is(firstRow.row[testTableColumnName], fakeName);
			t.is(firstRow.row[testTableSecondColumnName], fakeMail);

			const secondRowResponse = await request(app.getHttpServer())
				.get(`/table/row/${createConnectionRO.id}?tableName=${testTableName}&id=2`)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');

			const secondRow = JSON.parse(secondRowResponse.text);
			t.is(secondRowResponse.status, 200);
			t.is(secondRow.row[testTableColumnName], fakeName);
			t.is(secondRow.row[testTableSecondColumnName], fakeMail);
		});
	}

	currentTest = 'DELETE /table/row/:slug';

	test.serial(`${currentTest} should delete row in table and return result`, async (t) => {
		const connectionToTestDB = engine.connection(getTestData(mockFactory));
		const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
		const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
			await engine.createTestTable(connectionToTestDB);

		testTables.push(testTableName);

		const createConnectionResponse = await request(app.getHttpServer())
			.post('/connection')
			.send(connectionToTestDB)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		const createConnectionRO = JSON.parse(createConnectionResponse.text);
		t.is(createConnectionResponse.status, 201);

		const idForDeletion = 1;
		const deleteRowInTableResponse = await request(app.getHttpServer())
			.delete(`/table/row/${createConnectionRO.id}?tableName=${testTableName}&id=${idForDeletion}`)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');

		t.is(deleteRowInTableResponse.status, 200);
		const deleteRowInTableRO = JSON.parse(deleteRowInTableResponse.text);

		t.is(Object.hasOwn(deleteRowInTableRO, 'row'), true);

		//checking that the line was deleted
		const getTableRowsResponse = await request(app.getHttpServer())
			.get(`/table/rows/${createConnectionRO.id}?tableName=${testTableName}&page=1&perPage=50`)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		t.is(getTableRowsResponse.status, 200);

		const getTableRowsRO = JSON.parse(getTableRowsResponse.text);

		t.is(Object.hasOwn(getTableRowsRO, 'rows'), true);
		t.is(Object.hasOwn(getTableRowsRO, 'primaryColumns'), true);
		t.is(Object.hasOwn(getTableRowsRO, 'pagination'), true);

		const { rows, primaryColumns, pagination } = getTableRowsRO;

		t.is(rows.length, 41);
		const deletedRowIndex = rows.map((row: Record<string, unknown>) => row.id).indexOf(idForDeletion);
		t.is(deletedRowIndex < 0, true);
	});

	test.serial(`${currentTest} should throw an exception when connection id not passed in request`, async (t) => {
		const connectionToTestDB = engine.connection(getTestData(mockFactory));
		const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
		const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
			await engine.createTestTable(connectionToTestDB);

		testTables.push(testTableName);

		const createConnectionResponse = await request(app.getHttpServer())
			.post('/connection')
			.send(connectionToTestDB)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		const createConnectionRO = JSON.parse(createConnectionResponse.text);
		t.is(createConnectionResponse.status, 201);

		const idForDeletion = 1;
		const connectionId = '';
		const deleteRowInTableResponse = await request(app.getHttpServer())
			.delete(`/table/row/${connectionId}?tableName=${testTableName}&id=${idForDeletion}`)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');

		t.is(deleteRowInTableResponse.status, 404);

		//check that the line was not deleted
		const getTableRowsResponse = await request(app.getHttpServer())
			.get(`/table/rows/${createConnectionRO.id}?tableName=${testTableName}&page=1&perPage=50`)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		t.is(getTableRowsResponse.status, 200);

		const getTableRowsRO = JSON.parse(getTableRowsResponse.text);

		t.is(Object.hasOwn(getTableRowsRO, 'rows'), true);
		t.is(Object.hasOwn(getTableRowsRO, 'primaryColumns'), true);
		t.is(Object.hasOwn(getTableRowsRO, 'pagination'), true);

		const { rows, primaryColumns, pagination } = getTableRowsRO;

		t.is(rows.length, 42);
		const deletedRowIndex = rows.map((row: Record<string, unknown>) => row.id).indexOf(idForDeletion);
		t.is(deletedRowIndex < 0, false);
	});

	test.serial(
		`${currentTest} should throw an exception when connection id passed in request is incorrect`,
		async (t) => {
			const connectionToTestDB = engine.connection(getTestData(mockFactory));
			const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
			const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
				await engine.createTestTable(connectionToTestDB);

			testTables.push(testTableName);

			const createConnectionResponse = await request(app.getHttpServer())
				.post('/connection')
				.send(connectionToTestDB)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			const createConnectionRO = JSON.parse(createConnectionResponse.text);
			t.is(createConnectionResponse.status, 201);

			const idForDeletion = 1;
			const connectionId = faker.string.uuid();
			const deleteRowInTableResponse = await request(app.getHttpServer())
				.delete(`/table/row/${connectionId}?tableName=${testTableName}&id=${idForDeletion}`)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');

			t.is(deleteRowInTableResponse.status, 403);
			const { message } = JSON.parse(deleteRowInTableResponse.text);
			t.is(message, Messages.DONT_HAVE_PERMISSIONS);

			//check that the line was not deleted
			const getTableRowsResponse = await request(app.getHttpServer())
				.get(`/table/rows/${createConnectionRO.id}?tableName=${testTableName}&page=1&perPage=50`)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			t.is(getTableRowsResponse.status, 200);

			const getTableRowsRO = JSON.parse(getTableRowsResponse.text);

			t.is(Object.hasOwn(getTableRowsRO, 'rows'), true);
			t.is(Object.hasOwn(getTableRowsRO, 'primaryColumns'), true);
			t.is(Object.hasOwn(getTableRowsRO, 'pagination'), true);

			const { rows, primaryColumns, pagination } = getTableRowsRO;

			t.is(rows.length, 42);
			const deletedRowIndex = rows.map((row: Record<string, unknown>) => row.id).indexOf(idForDeletion);
			t.is(deletedRowIndex < 0, false);
		},
	);

	test.serial(`${currentTest} should throw an exception when tableName not passed in request`, async (t) => {
		const connectionToTestDB = engine.connection(getTestData(mockFactory));
		const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
		const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
			await engine.createTestTable(connectionToTestDB);

		testTables.push(testTableName);

		const createConnectionResponse = await request(app.getHttpServer())
			.post('/connection')
			.send(connectionToTestDB)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		const createConnectionRO = JSON.parse(createConnectionResponse.text);
		t.is(createConnectionResponse.status, 201);

		const idForDeletion = 1;
		const fakeTableName = '';
		const deleteRowInTableResponse = await request(app.getHttpServer())
			.delete(`/table/row/${createConnectionRO.id}?tableName=${fakeTableName}&id=${idForDeletion}`)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');

		t.is(deleteRowInTableResponse.status, 400);
		const { message } = JSON.parse(deleteRowInTableResponse.text);
		t.is(message, Messages.TABLE_NAME_MISSING);

		//check that the line was not deleted
		const getTableRowsResponse = await request(app.getHttpServer())
			.get(`/table/rows/${createConnectionRO.id}?tableName=${testTableName}&page=1&perPage=50`)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		t.is(getTableRowsResponse.status, 200);

		const getTableRowsRO = JSON.parse(getTableRowsResponse.text);

		t.is(Object.hasOwn(getTableRowsRO, 'rows'), true);
		t.is(Object.hasOwn(getTableRowsRO, 'primaryColumns'), true);
		t.is(Object.hasOwn(getTableRowsRO, 'pagination'), true);

		const { rows, primaryColumns, pagination } = getTableRowsRO;

		t.is(rows.length, 42);
		const deletedRowIndex = rows.map((row: Record<string, unknown>) => row.id).indexOf(idForDeletion);
		t.is(deletedRowIndex < 0, false);
	});

	test.serial(`${currentTest} should throw an exception when tableName passed in request is incorrect`, async (t) => {
		const connectionToTestDB = engine.connection(getTestData(mockFactory));
		const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
		const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
			await engine.createTestTable(connectionToTestDB);

		testTables.push(testTableName);

		const createConnectionResponse = await request(app.getHttpServer())
			.post('/connection')
			.send(connectionToTestDB)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		const createConnectionRO = JSON.parse(createConnectionResponse.text);
		t.is(createConnectionResponse.status, 201);

		const idForDeletion = 1;
		const fakeTableName = `${faker.lorem.words(1)}_${faker.string.uuid()}`;
		const deleteRowInTableResponse = await request(app.getHttpServer())
			.delete(`/table/row/${createConnectionRO.id}?tableName=${fakeTableName}&id=${idForDeletion}`)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');

		t.is(deleteRowInTableResponse.status, 400);
		const { message } = JSON.parse(deleteRowInTableResponse.text);
		t.is(message, Messages.TABLE_NOT_FOUND);

		//check that the line was not deleted
		const getTableRowsResponse = await request(app.getHttpServer())
			.get(`/table/rows/${createConnectionRO.id}?tableName=${testTableName}&page=1&perPage=50`)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		t.is(getTableRowsResponse.status, 200);

		const getTableRowsRO = JSON.parse(getTableRowsResponse.text);

		t.is(Object.hasOwn(getTableRowsRO, 'rows'), true);
		t.is(Object.hasOwn(getTableRowsRO, 'primaryColumns'), true);
		t.is(Object.hasOwn(getTableRowsRO, 'pagination'), true);

		const { rows, primaryColumns, pagination } = getTableRowsRO;

		t.is(rows.length, 42);
		const deletedRowIndex = rows.map((row: Record<string, unknown>) => row.id).indexOf(idForDeletion);
		t.is(deletedRowIndex < 0, false);
	});

	test.serial(`${currentTest} should throw an exception when primary key not passed in request`, async (t) => {
		const connectionToTestDB = engine.connection(getTestData(mockFactory));
		const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
		const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
			await engine.createTestTable(connectionToTestDB);

		testTables.push(testTableName);

		const createConnectionResponse = await request(app.getHttpServer())
			.post('/connection')
			.send(connectionToTestDB)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		const createConnectionRO = JSON.parse(createConnectionResponse.text);
		t.is(createConnectionResponse.status, 201);

		const idForDeletion = 1;
		const deleteRowInTableResponse = await request(app.getHttpServer())
			.delete(`/table/row/${createConnectionRO.id}?tableName=${testTableName}&`)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');

		t.is(deleteRowInTableResponse.status, 400);
		const { message } = JSON.parse(deleteRowInTableResponse.text);
		t.is(message, Messages.PRIMARY_KEY_INVALID);

		//check that the line was not deleted
		const getTableRowsResponse = await request(app.getHttpServer())
			.get(`/table/rows/${createConnectionRO.id}?tableName=${testTableName}&page=1&perPage=50`)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		t.is(getTableRowsResponse.status, 200);

		const getTableRowsRO = JSON.parse(getTableRowsResponse.text);

		t.is(Object.hasOwn(getTableRowsRO, 'rows'), true);
		t.is(Object.hasOwn(getTableRowsRO, 'primaryColumns'), true);
		t.is(Object.hasOwn(getTableRowsRO, 'pagination'), true);

		const { rows, primaryColumns, pagination } = getTableRowsRO;

		t.is(rows.length, 42);
		const deletedRowIndex = rows.map((row: Record<string, unknown>) => row.id).indexOf(idForDeletion);
		t.is(deletedRowIndex < 0, false);
	});

	test.serial(
		`${currentTest} should throw an exception when primary key passed in request has incorrect field name`,
		async (t) => {
			const connectionToTestDB = engine.connection(getTestData(mockFactory));
			const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
			const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
				await engine.createTestTable(connectionToTestDB);

			testTables.push(testTableName);

			const createConnectionResponse = await request(app.getHttpServer())
				.post('/connection')
				.send(connectionToTestDB)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			const createConnectionRO = JSON.parse(createConnectionResponse.text);
			t.is(createConnectionResponse.status, 201);

			const idForDeletion = 1;
			const deleteRowInTableResponse = await request(app.getHttpServer())
				.delete(`/table/row/${createConnectionRO.id}?tableName=${testTableName}&fakePKey=1`)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');

			t.is(deleteRowInTableResponse.status, 400);
			const { message } = JSON.parse(deleteRowInTableResponse.text);
			t.is(message, Messages.PRIMARY_KEY_INVALID);

			//check that the line was not deleted
			const getTableRowsResponse = await request(app.getHttpServer())
				.get(`/table/rows/${createConnectionRO.id}?tableName=${testTableName}&page=1&perPage=50`)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			t.is(getTableRowsResponse.status, 200);

			const getTableRowsRO = JSON.parse(getTableRowsResponse.text);

			t.is(Object.hasOwn(getTableRowsRO, 'rows'), true);
			t.is(Object.hasOwn(getTableRowsRO, 'primaryColumns'), true);
			t.is(Object.hasOwn(getTableRowsRO, 'pagination'), true);

			const { rows, primaryColumns, pagination } = getTableRowsRO;

			t.is(rows.length, 42);
			const deletedRowIndex = rows.map((row: Record<string, unknown>) => row.id).indexOf(idForDeletion);
			t.is(deletedRowIndex < 0, false);
		},
	);

	test.serial(
		`${currentTest} should throw an exception when primary key passed in request has incorrect field value`,
		async (t) => {
			const connectionToTestDB = engine.connection(getTestData(mockFactory));
			const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
			const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
				await engine.createTestTable(connectionToTestDB);

			testTables.push(testTableName);

			const createConnectionResponse = await request(app.getHttpServer())
				.post('/connection')
				.send(connectionToTestDB)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			const createConnectionRO = JSON.parse(createConnectionResponse.text);
			t.is(createConnectionResponse.status, 201);

			const deleteRowInTableResponse = await request(app.getHttpServer())
				.delete(`/table/row/${createConnectionRO.id}?tableName=${testTableName}&id=100000`)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');

			const deleteRowInTableRO = JSON.parse(deleteRowInTableResponse.text);
			t.is(deleteRowInTableResponse.status, 400);
			t.is(deleteRowInTableRO.message, Messages.ROW_PRIMARY_KEY_NOT_FOUND);
		},
	);

	currentTest = 'GET /table/row/:slug';

	test.serial(`${currentTest} found row`, async (t) => {
		const connectionToTestDB = engine.connection(getTestData(mockFactory));
		const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
		const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
			await engine.createTestTable(connectionToTestDB);

		testTables.push(testTableName);

		const createConnectionResponse = await request(app.getHttpServer())
			.post('/connection')
			.send(connectionToTestDB)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		const createConnectionRO = JSON.parse(createConnectionResponse.text);
		t.is(createConnectionResponse.status, 201);

		const idForSearch = 1;
		const foundRowInTableResponse = await request(app.getHttpServer())
			.get(`/table/row/${createConnectionRO.id}?tableName=${testTableName}&id=${idForSearch}`)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');

		t.is(foundRowInTableResponse.status, 200);
		const foundRowInTableRO = JSON.parse(foundRowInTableResponse.text);
		t.is(Object.hasOwn(foundRowInTableRO, 'row'), true);
		t.is(Object.hasOwn(foundRowInTableRO, 'structure'), true);
		t.is(Object.hasOwn(foundRowInTableRO, 'foreignKeys'), true);
		t.is(Object.hasOwn(foundRowInTableRO, 'primaryColumns'), true);
		t.is(Object.hasOwn(foundRowInTableRO, 'readonly_fields'), true);
		t.is(typeof foundRowInTableRO.row, 'object');
		t.is(typeof foundRowInTableRO.structure, 'object');
		t.is(typeof foundRowInTableRO.primaryColumns, 'object');
		t.is(typeof foundRowInTableRO.readonly_fields, 'object');
		t.is(typeof foundRowInTableRO.foreignKeys, 'object');
		t.is(foundRowInTableRO.row.id, 1);
		t.is(foundRowInTableRO.row[testTableColumnName], testSearchedUserName);
		t.is(Object.keys(foundRowInTableRO.row).length, 5);
	});

	test.serial(`${currentTest} should throw an exception, when connection id is not passed in request`, async (t) => {
		const connectionToTestDB = engine.connection(getTestData(mockFactory));
		const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
		const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
			await engine.createTestTable(connectionToTestDB);

		testTables.push(testTableName);

		const createConnectionResponse = await request(app.getHttpServer())
			.post('/connection')
			.send(connectionToTestDB)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		const createConnectionRO = JSON.parse(createConnectionResponse.text);
		t.is(createConnectionResponse.status, 201);
		const idForSearch = 1;
		createConnectionRO.id = '';
		const foundRowInTableResponse = await request(app.getHttpServer())
			.get(`/table/row/${createConnectionRO.id}?tableName=${testTableName}&id=${idForSearch}`)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');

		t.is(foundRowInTableResponse.status, 404);
	});

	test.serial(
		`${currentTest} should throw an exception, when connection id passed in request is incorrect`,
		async (t) => {
			const connectionToTestDB = engine.connection(getTestData(mockFactory));
			const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
			const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
				await engine.createTestTable(connectionToTestDB);

			testTables.push(testTableName);

			const createConnectionResponse = await request(app.getHttpServer())
				.post('/connection')
				.send(connectionToTestDB)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			const createConnectionRO = JSON.parse(createConnectionResponse.text);
			t.is(createConnectionResponse.status, 201);

			const idForSearch = 1;
			createConnectionRO.id = faker.string.uuid();
			const foundRowInTableResponse = await request(app.getHttpServer())
				.get(`/table/row/${createConnectionRO.id}?tableName=${testTableName}&id=${idForSearch}`)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');

			t.is(foundRowInTableResponse.status, 403);
			const { message } = JSON.parse(foundRowInTableResponse.text);
			t.is(message, Messages.DONT_HAVE_PERMISSIONS);
		},
	);

	test.serial(`${currentTest} should throw an exception, when tableName in not passed in request`, async (t) => {
		const connectionToTestDB = engine.connection(getTestData(mockFactory));
		const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
		const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
			await engine.createTestTable(connectionToTestDB);

		testTables.push(testTableName);

		const createConnectionResponse = await request(app.getHttpServer())
			.post('/connection')
			.send(connectionToTestDB)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		const createConnectionRO = JSON.parse(createConnectionResponse.text);
		t.is(createConnectionResponse.status, 201);

		const idForSearch = 1;
		const fakeTableName = '';
		const foundRowInTableResponse = await request(app.getHttpServer())
			.get(`/table/row/${createConnectionRO.id}?tableName=${fakeTableName}&id=${idForSearch}`)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');

		t.is(foundRowInTableResponse.status, 400);
		const { message } = JSON.parse(foundRowInTableResponse.text);
		t.is(message, Messages.TABLE_NAME_MISSING);
	});

	test.serial(`${currentTest} should throw an exception, when tableName passed in request is incorrect`, async (t) => {
		const connectionToTestDB = engine.connection(getTestData(mockFactory));
		const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
		const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
			await engine.createTestTable(connectionToTestDB);

		testTables.push(testTableName);

		const createConnectionResponse = await request(app.getHttpServer())
			.post('/connection')
			.send(connectionToTestDB)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		const createConnectionRO = JSON.parse(createConnectionResponse.text);
		t.is(createConnectionResponse.status, 201);

		const idForSearch = 1;
		const fakeTableName = `${faker.lorem.words(1)}_${faker.string.uuid()}`;
		const foundRowInTableResponse = await request(app.getHttpServer())
			.get(`/table/row/${createConnectionRO.id}?tableName=${fakeTableName}&id=${idForSearch}`)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');

		t.is(foundRowInTableResponse.status, 400);
		const { message } = JSON.parse(foundRowInTableResponse.text);
		t.is(message, Messages.TABLE_NOT_FOUND);
	});

	primaryKeyErrorTest(
		`${currentTest} should throw an exception, when primary key is not passed in request`,
		async (t) => {
			const connectionToTestDB = engine.connection(getTestData(mockFactory));
			const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
			const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
				await engine.createTestTable(connectionToTestDB);

			testTables.push(testTableName);

			const createConnectionResponse = await request(app.getHttpServer())
				.post('/connection')
				.send(connectionToTestDB)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			const createConnectionRO = JSON.parse(createConnectionResponse.text);
			t.is(createConnectionResponse.status, 201);

			const foundRowInTableResponse = await request(app.getHttpServer())
				.get(`/table/row/${createConnectionRO.id}?tableName=${testTableName}&`)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');

			t.is(foundRowInTableResponse.status, 400);
			const { message } = JSON.parse(foundRowInTableResponse.text);
			t.is(message, Messages.PRIMARY_KEY_INVALID);
		},
	);

	primaryKeyErrorTest(
		`${currentTest} should throw an exception, when primary key passed in request has incorrect name`,
		async (t) => {
			const connectionToTestDB = engine.connection(getTestData(mockFactory));
			const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
			const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
				await engine.createTestTable(connectionToTestDB);

			testTables.push(testTableName);

			const createConnectionResponse = await request(app.getHttpServer())
				.post('/connection')
				.send(connectionToTestDB)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			const createConnectionRO = JSON.parse(createConnectionResponse.text);
			t.is(createConnectionResponse.status, 201);

			const idForSearch = 1;
			const foundRowInTableResponse = await request(app.getHttpServer())
				.get(`/table/row/${createConnectionRO.id}?tableName=${testTableName}&fakeKeyName=${idForSearch}`)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');

			t.is(foundRowInTableResponse.status, 400);
			const { message } = JSON.parse(foundRowInTableResponse.text);
			t.is(message, Messages.PRIMARY_KEY_INVALID);
		},
	);

	test.serial(
		`${currentTest} should throw an exception, when primary key passed in request has incorrect value`,
		async (t) => {
			const connectionToTestDB = engine.connection(getTestData(mockFactory));
			const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
			const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
				await engine.createTestTable(connectionToTestDB);

			testTables.push(testTableName);

			const createConnectionResponse = await request(app.getHttpServer())
				.post('/connection')
				.send(connectionToTestDB)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			const createConnectionRO = JSON.parse(createConnectionResponse.text);
			t.is(createConnectionResponse.status, 201);

			const idForSearch = 1000000;
			const foundRowInTableResponse = await request(app.getHttpServer())
				.get(`/table/row/${createConnectionRO.id}?tableName=${testTableName}&id=${idForSearch}`)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');

			t.is(foundRowInTableResponse.status, 400);
			const { message } = JSON.parse(foundRowInTableResponse.text);
			t.is(message, Messages.ROW_PRIMARY_KEY_NOT_FOUND);
		},
	);

	currentTest = 'PUT /table/rows/delete/:slug';

	test.serial(`${currentTest} should delete row in table and return result`, async (t) => {
		const connectionToTestDB = engine.connection(getTestData(mockFactory));
		const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
		const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
			await engine.createTestTable(connectionToTestDB);

		testTables.push(testTableName);

		const createConnectionResponse = await request(app.getHttpServer())
			.post('/connection')
			.send(connectionToTestDB)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		const createConnectionRO = JSON.parse(createConnectionResponse.text);
		t.is(createConnectionResponse.status, 201);
		const primaryKeysForDeletion: Array<Record<string, unknown>> = [
			{
				id: 1,
			},
			{
				id: 10,
			},
			{
				id: 32,
			},
		];
		const deleteRowsInTableResponse = await request(app.getHttpServer())
			.put(`/table/rows/delete/${createConnectionRO.id}?tableName=${testTableName}`)
			.send(primaryKeysForDeletion)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');

		t.is(deleteRowsInTableResponse.status, 200);
		const _deleteRowInTableRO = JSON.parse(deleteRowsInTableResponse.text);

		//checking that the line was deleted
		const getTableRowsResponse = await request(app.getHttpServer())
			.get(`/table/rows/${createConnectionRO.id}?tableName=${testTableName}&page=1&perPage=50`)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');
		t.is(getTableRowsResponse.status, 200);

		const getTableRowsRO = JSON.parse(getTableRowsResponse.text);

		t.is(Object.hasOwn(getTableRowsRO, 'rows'), true);
		t.is(Object.hasOwn(getTableRowsRO, 'primaryColumns'), true);
		t.is(Object.hasOwn(getTableRowsRO, 'pagination'), true);
		// check that lines was deleted

		const { rows, primaryColumns, pagination } = getTableRowsRO;

		t.is(rows.length, testEntitiesSeedsCount - primaryKeysForDeletion.length);

		for (const key of primaryKeysForDeletion) {
			t.is(
				rows.findIndex((row) => row.id === key.id),
				-1,
			);
		}

		// check that table deletaion was logged
		const tableLogsResponse = await request(app.getHttpServer())
			.get(`/logs/${createConnectionRO.id}?tableName=${testTableName}`)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');

		t.is(tableLogsResponse.status, 200);

		const tableLogsRO = JSON.parse(tableLogsResponse.text);
		t.is(tableLogsRO.logs.length, primaryKeysForDeletion.length + 1);
		const onlyDeleteLogs = tableLogsRO.logs.filter((log) => log.operationType === LogOperationTypeEnum.deleteRow);
		for (const key of primaryKeysForDeletion) {
			t.is(onlyDeleteLogs.findIndex((log) => log.received_data.id === key.id) >= 0, true);
		}
	});

	test.serial(`${currentTest} should test connection and return result`, async (t) => {
		const connectionToTestDB = engine.connection(getTestData(mockFactory));
		const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;

		const testConnectionResponse = await request(app.getHttpServer())
			.post('/connection/test/')
			.send(connectionToTestDB)
			.set('Cookie', firstUserToken)
			.set('Content-Type', 'application/json')
			.set('Accept', 'application/json');

		t.is(testConnectionResponse.status, 201);
		const { message } = JSON.parse(testConnectionResponse.text);
		t.is(message, 'Successfully connected');
	});

	if (engine.hasInAndBetweenFilterTests) {
		currentTest = 'POST /table/rows/find/:slug';

		test.serial(`${currentTest} should return rows filtered by IN operator in body`, async (t) => {
			const connectionToTestDB = engine.connection(getTestData(mockFactory));
			const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
			const { testTableName } = await engine.createTestTable(connectionToTestDB);

			testTables.push(testTableName);

			const createConnectionResponse = await request(app.getHttpServer())
				.post('/connection')
				.send(connectionToTestDB)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			const createConnectionRO = JSON.parse(createConnectionResponse.text);
			t.is(createConnectionResponse.status, 201);

			const filters = {
				id: { in: ['1', '22', '38'] },
			};

			const getTableRowsResponse = await request(app.getHttpServer())
				.post(`/table/rows/find/${createConnectionRO.id}?tableName=${testTableName}&page=1&perPage=20`)
				.send({ filters })
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');

			const getTableRowsRO = JSON.parse(getTableRowsResponse.text);
			t.is(getTableRowsResponse.status, 200);
			t.is(getTableRowsRO.rows.length, 3);
			const returnedIds = getTableRowsRO.rows.map((row) => row.id).sort((a, b) => a - b);
			t.deepEqual(returnedIds, [1, 22, 38]);
		});

		test.serial(`${currentTest} should return rows filtered by IN operator in query params`, async (t) => {
			const connectionToTestDB = engine.connection(getTestData(mockFactory));
			const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
			const { testTableName } = await engine.createTestTable(connectionToTestDB);

			testTables.push(testTableName);

			const createConnectionResponse = await request(app.getHttpServer())
				.post('/connection')
				.send(connectionToTestDB)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			const createConnectionRO = JSON.parse(createConnectionResponse.text);
			t.is(createConnectionResponse.status, 201);

			const getTableRowsResponse = await request(app.getHttpServer())
				.get(`/table/rows/${createConnectionRO.id}?tableName=${testTableName}&page=1&perPage=20&f_id__in=1,22,38`)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');

			const getTableRowsRO = JSON.parse(getTableRowsResponse.text);
			t.is(getTableRowsResponse.status, 200);
			t.is(getTableRowsRO.rows.length, 3);
			const returnedIds = getTableRowsRO.rows.map((row) => row.id).sort((a, b) => a - b);
			t.deepEqual(returnedIds, [1, 22, 38]);
		});

		test.serial(`${currentTest} should return rows filtered by BETWEEN operator in body`, async (t) => {
			const connectionToTestDB = engine.connection(getTestData(mockFactory));
			const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
			const { testTableName } = await engine.createTestTable(connectionToTestDB);

			testTables.push(testTableName);

			const createConnectionResponse = await request(app.getHttpServer())
				.post('/connection')
				.send(connectionToTestDB)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			const createConnectionRO = JSON.parse(createConnectionResponse.text);
			t.is(createConnectionResponse.status, 201);

			const filters = {
				id: { between: ['20', '25'] },
			};

			const getTableRowsResponse = await request(app.getHttpServer())
				.post(`/table/rows/find/${createConnectionRO.id}?tableName=${testTableName}&page=1&perPage=20`)
				.send({ filters })
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');

			const getTableRowsRO = JSON.parse(getTableRowsResponse.text);
			t.is(getTableRowsResponse.status, 200);
			t.is(getTableRowsRO.rows.length, 6);
			const returnedIds = getTableRowsRO.rows.map((row) => row.id).sort((a, b) => a - b);
			t.deepEqual(returnedIds, [20, 21, 22, 23, 24, 25]);
		});

		test.serial(`${currentTest} should return rows filtered by BETWEEN operator in query params`, async (t) => {
			const connectionToTestDB = engine.connection(getTestData(mockFactory));
			const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;
			const { testTableName } = await engine.createTestTable(connectionToTestDB);

			testTables.push(testTableName);

			const createConnectionResponse = await request(app.getHttpServer())
				.post('/connection')
				.send(connectionToTestDB)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			const createConnectionRO = JSON.parse(createConnectionResponse.text);
			t.is(createConnectionResponse.status, 201);

			const getTableRowsResponse = await request(app.getHttpServer())
				.get(`/table/rows/${createConnectionRO.id}?tableName=${testTableName}&page=1&perPage=20&f_id__between=20,25`)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');

			const getTableRowsRO = JSON.parse(getTableRowsResponse.text);
			t.is(getTableRowsResponse.status, 200);
			t.is(getTableRowsRO.rows.length, 6);
			const returnedIds = getTableRowsRO.rows.map((row) => row.id).sort((a, b) => a - b);
			t.deepEqual(returnedIds, [20, 21, 22, 23, 24, 25]);
		});
	}

	if (engine.csvTests !== 'none') {
		currentTest = 'GET table/csv/:slug';

		test.serial(`${currentTest} should return csv file with table data`, async (t) => {
			const connectionToTestDB = engine.connection(getTestData(mockFactory));
			const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;

			const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
				await engine.createTestTable(connectionToTestDB);

			const createConnectionResponse = await request(app.getHttpServer())
				.post('/connection')
				.send(connectionToTestDB)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			const createConnectionRO = JSON.parse(createConnectionResponse.text);
			t.is(createConnectionResponse.status, 201);

			const getTableCsvResponse = await request(app.getHttpServer())
				.post(`/table/csv/export/${createConnectionRO.id}?tableName=${testTableName}`)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'text/csv')
				.set('Accept', 'text/csv');

			if (getTableCsvResponse.status !== 201) {
				console.log(getTableCsvResponse.text);
			}
			t.is(getTableCsvResponse.status, 201);
			const fileName = `${testTableName}.csv`;
			const downloadedFilePatch = join(os.tmpdir(), fileName);

			// eslint-disable-next-line security/detect-non-literal-fs-filename
			fs.writeFileSync(downloadedFilePatch, getTableCsvResponse.body);

			// eslint-disable-next-line security/detect-non-literal-fs-filename
			const isFileExists = fs.existsSync(downloadedFilePatch);
			t.is(isFileExists, true);
		});

		test.serial(
			`${currentTest} should return csv file with table data with search, with pagination, with sorting,
		with search and pagination: page=1, perPage=2 and DESC sorting`,
			async (t) => {
				const connectionToTestDB = engine.connection(getTestData(mockFactory));
				const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;

				const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
					await engine.createTestTable(connectionToTestDB);

				const createConnectionResponse = await request(app.getHttpServer())
					.post('/connection')
					.send(connectionToTestDB)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				const createConnectionRO = JSON.parse(createConnectionResponse.text);
				t.is(createConnectionResponse.status, 201);

				const createTableSettingsDTO = mockFactory.generateTableSettings(
					createConnectionRO.id,
					testTableName,
					[testTableColumnName],
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
					undefined,
				);

				const createPersonalTableSettingsDTO = mockFactory.generatePersonalTableSettingsDto(
					undefined,
					3,
					QueryOrderingEnum.DESC,
					'id',
				);

				const createPersonalTableSettingsResponse = await request(app.getHttpServer())
					.put(`/settings/personal/${createConnectionRO.id}`)
					.query({ tableName: testTableName })
					.send(createPersonalTableSettingsDTO)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');

				t.is(createPersonalTableSettingsResponse.status, 200);

				const createTableSettingsResponse = await request(app.getHttpServer())
					.post(`/settings?connectionId=${createConnectionRO.id}&tableName=${testTableName}`)
					.send(createTableSettingsDTO)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'application/json')
					.set('Accept', 'application/json');
				t.is(createTableSettingsResponse.status, 201);

				const getTableCsvResponse = await request(app.getHttpServer())
					.post(
						`/table/csv/export/${createConnectionRO.id}?tableName=${testTableName}&search=${testSearchedUserName}&page=1&perPage=2`,
					)
					.set('Cookie', firstUserToken)
					.set('Content-Type', 'text/csv')
					.set('Accept', 'text/csv');

				if (getTableCsvResponse.status !== 201) {
					console.log(getTableCsvResponse.text);
				}
				t.is(getTableCsvResponse.status, 201);
				const fileName = `${testTableName}.csv`;
				const downloadedFilePatch = join(os.tmpdir(), fileName);

				// eslint-disable-next-line security/detect-non-literal-fs-filename
				fs.writeFileSync(downloadedFilePatch, getTableCsvResponse.body);

				// eslint-disable-next-line security/detect-non-literal-fs-filename
				const isFileExists = fs.existsSync(downloadedFilePatch);
				t.is(isFileExists, true);
			},
		);

		currentTest = 'POST /table/csv/import/:slug';
		test.serial(`${currentTest} should import csv file with table data`, async (t) => {
			const connectionToTestDB = engine.connection(getTestData(mockFactory));
			const firstUserToken = (await registerUserAndReturnUserInfo(app)).token;

			const { testTableName, testTableColumnName, testEntitiesSeedsCount, testTableSecondColumnName } =
				await engine.createTestTable(connectionToTestDB);

			const createConnectionResponse = await request(app.getHttpServer())
				.post('/connection')
				.send(connectionToTestDB)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			const createConnectionRO = JSON.parse(createConnectionResponse.text);
			t.is(createConnectionResponse.status, 201);

			const createTableSettingsDTO = mockFactory.generateTableSettings(
				createConnectionRO.id,
				testTableName,
				[testTableColumnName],
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
				undefined,
			);

			const createPersonalTableSettingsDTO = mockFactory.generatePersonalTableSettingsDto(
				undefined,
				3,
				QueryOrderingEnum.DESC,
				'id',
			);

			const createPersonalTableSettingsResponse = await request(app.getHttpServer())
				.put(`/settings/personal/${createConnectionRO.id}`)
				.query({ tableName: testTableName })
				.send(createPersonalTableSettingsDTO)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');

			t.is(createPersonalTableSettingsResponse.status, 200);

			const createTableSettingsResponse = await request(app.getHttpServer())
				.post(`/settings?connectionId=${createConnectionRO.id}&tableName=${testTableName}`)
				.send(createTableSettingsDTO)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');
			t.is(createTableSettingsResponse.status, 201);

			const getTableCsvResponse = await request(app.getHttpServer())
				.post(
					`/table/csv/export/${createConnectionRO.id}?tableName=${testTableName}&search=${testSearchedUserName}&page=1&perPage=2`,
				)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'text/csv')
				.set('Accept', 'text/csv');

			if (getTableCsvResponse.status !== 201) {
				console.log(getTableCsvResponse.text);
			}
			t.is(getTableCsvResponse.status, 201);
			const fileName = `${testTableName}.csv`;
			const downloadedFilePatch = join(os.tmpdir(), fileName);

			// eslint-disable-next-line security/detect-non-literal-fs-filename
			fs.writeFileSync(downloadedFilePatch, getTableCsvResponse.body);
			// eslint-disable-next-line security/detect-non-literal-fs-filename
			const isFileExists = fs.existsSync(downloadedFilePatch);
			t.is(isFileExists, true);

			function changeIdFieldsValuesInCsvFile(filePatch: string) {
				// eslint-disable-next-line security/detect-non-literal-fs-filename
				const fileContent = fs.readFileSync(filePatch).toString();
				const rows = fileContent.split('\n');
				const newRows = rows.map((row, index) => {
					if (index === 0) {
						return row;
					}
					const columns = row.split(',');
					if (columns.length === 1) {
						return row;
					}
					columns[0] = `5${index}`;
					return columns.join(',');
				});
				return newRows.join('\n');
			}

			function deleteIdColumnsInCSVFile(filePatch: string) {
				// eslint-disable-next-line security/detect-non-literal-fs-filename
				const fileContent = fs.readFileSync(filePatch).toString();
				const rows = fileContent.split('\n');
				const newRows = rows.map((row) => {
					const columns = row.split(',');
					if (columns.length === 1) {
						return row;
					}
					columns.shift();
					return columns.join(',');
				});
				return newRows.join('\n');
			}

			const newFileContent =
				engine.csvTests === 'idColumnDropped'
					? deleteIdColumnsInCSVFile(downloadedFilePatch)
					: changeIdFieldsValuesInCsvFile(downloadedFilePatch);
			// eslint-disable-next-line security/detect-non-literal-fs-filename
			fs.writeFileSync(downloadedFilePatch, newFileContent);

			const importCsvResponse = await request(app.getHttpServer())
				.post(`/table/csv/import/${createConnectionRO.id}?tableName=${testTableName}`)
				.attach('file', downloadedFilePatch)
				.set('Cookie', firstUserToken)
				.set('Accept', 'application/json');

			const _importCsvResponseRO = JSON.parse(importCsvResponse.text);
			t.is(importCsvResponse.status, 201);

			//checking that the lines was added

			const getTableRowsResponse = await request(app.getHttpServer())
				.get(`/table/rows/${createConnectionRO.id}?tableName=${testTableName}&page=1&perPage=50`)
				.set('Cookie', firstUserToken)
				.set('Content-Type', 'application/json')
				.set('Accept', 'application/json');

			const getTableRowsRO = JSON.parse(getTableRowsResponse.text);
			t.is(getTableRowsResponse.status, 200);
			const addedRows = getTableRowsRO.rows.filter((row: Record<string, any>) => row.id > testEntitiesSeedsCount);
			t.is(addedRows.length, 2);
		});
	}
}
