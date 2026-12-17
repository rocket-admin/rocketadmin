import { defineTableE2eTests } from '../../suites/table-e2e.suite.js';
import { createTestTableForMSSQLWithChema } from '../../utils/create-test-table.js';

// The table e2e tests for MSSQL with a schema. The tests are in
// `test/suites/table-e2e.suite.ts`.
defineTableE2eTests({
	setup: 'selfHosted',
	connection: (data) => data.connectionToTestMSSQLSchemaInDocker,
	createTestTable: (connectionParams) => createTestTableForMSSQLWithChema(connectionParams),
	primaryKeyDataType: 'int',
	searchedDescription: '25',
	rowsOnFirstPageOfSearchWithRange: 2,
	hasNoCacheStructureTests: false,
	skipsPrimaryKeyErrorTestsOfGetRow: true,
	hasBulkUpdateTest: false,
	csvTests: 'none',
	hasInAndBetweenFilterTests: false,
	hasMasterPassword: false,
});
