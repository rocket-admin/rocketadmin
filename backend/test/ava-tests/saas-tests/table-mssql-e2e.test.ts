import { defineTableE2eTests } from '../../suites/table-e2e.suite.js';
import { createTestTable } from '../../utils/create-test-table.js';

// The table e2e tests for MSSQL, with the backend in the saas mode. The tests are in
// `test/suites/table-e2e.suite.ts`.
defineTableE2eTests({
	setup: 'saas',
	connection: (data) => data.connectionToTestMSSQL,
	createTestTable: (connectionParams) => createTestTable(connectionParams),
	primaryKeyDataType: 'int',
	searchedDescription: '25',
	rowsOnFirstPageOfSearchWithRange: 2,
	hasNoCacheStructureTests: false,
	skipsPrimaryKeyErrorTestsOfGetRow: false,
	hasBulkUpdateTest: true,
	csvTests: 'idColumnDropped',
	hasInAndBetweenFilterTests: false,
	hasMasterPassword: false,
});
