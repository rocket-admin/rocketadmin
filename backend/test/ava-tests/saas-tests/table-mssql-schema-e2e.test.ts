import { defineTableE2eTests } from '../../suites/table-e2e.suite.js';
import { createTestTableForMSSQLWithChema } from '../../utils/create-test-table.js';

// The table e2e tests for MSSQL with a schema, with the backend in the saas mode. The tests are in
// `test/suites/table-e2e.suite.ts`.
defineTableE2eTests({
	setup: 'saas',
	connection: (data) => data.connectionToTestMSSQLSchemaInDocker,
	createTestTable: (connectionParams) => createTestTableForMSSQLWithChema(connectionParams),
	primaryKeyDataType: 'int',
	searchedDescription: '25',
	rowsOnFirstPageOfSearchWithRange: 2,
	hasNoCacheStructureTests: false,
	skipsPrimaryKeyErrorTestsOfGetRow: false,
	hasBulkUpdateTest: true,
	csvTests: 'none',
	hasInAndBetweenFilterTests: false,
	hasMasterPassword: false,
});
