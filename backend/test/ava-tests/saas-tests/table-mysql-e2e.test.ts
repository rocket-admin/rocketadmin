import { defineTableE2eTests } from '../../suites/table-e2e.suite.js';
import { createTestTable } from '../../utils/create-test-table.js';

// The table e2e tests for MySQL, with the backend in the saas mode. The tests are in
// `test/suites/table-e2e.suite.ts`.
defineTableE2eTests({
	setup: 'saas',
	connection: (data) => data.connectionToMySQL,
	createTestTable: (connectionParams) => createTestTable(connectionParams),
	primaryKeyDataType: 'int',
	searchedDescription: '25',
	rowsOnFirstPageOfSearchWithRange: 1,
	hasNoCacheStructureTests: false,
	skipsPrimaryKeyErrorTestsOfGetRow: false,
	hasBulkUpdateTest: true,
	csvTests: 'idsChanged',
	hasInAndBetweenFilterTests: false,
	hasMasterPassword: false,
});
