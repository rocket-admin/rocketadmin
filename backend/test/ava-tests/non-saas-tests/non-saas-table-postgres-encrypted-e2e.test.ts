import { defineTableE2eTests } from '../../suites/table-e2e.suite.js';
import { createTestTable } from '../../utils/create-test-table.js';

// The table e2e tests for PostgreSQL with master encryption. The tests are in
// `test/suites/table-e2e.suite.ts`.
defineTableE2eTests({
	setup: 'selfHosted',
	connection: (data) => data.encryptedPostgresConnection,
	createTestTable: (connectionParams) => createTestTable(connectionParams),
	primaryKeyDataType: 'integer',
	searchedDescription: '5',
	rowsOnFirstPageOfSearchWithRange: 1,
	hasNoCacheStructureTests: false,
	skipsPrimaryKeyErrorTestsOfGetRow: false,
	hasBulkUpdateTest: false,
	csvTests: 'none',
	hasInAndBetweenFilterTests: false,
	hasMasterPassword: true,
});
