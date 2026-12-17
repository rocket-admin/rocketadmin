import { defineTableE2eTests } from '../../suites/table-e2e.suite.js';
import { createTestPostgresTableWithSchema } from '../../utils/create-test-table.js';

// The table e2e tests for PostgreSQL with a schema. The tests are in
// `test/suites/table-e2e.suite.ts`.
defineTableE2eTests({
	setup: 'selfHosted',
	connection: (data) => data.connectionToPostgresSchema,
	createTestTable: (connectionParams) => createTestPostgresTableWithSchema(connectionParams),
	primaryKeyDataType: 'integer',
	searchedDescription: '5',
	rowsOnFirstPageOfSearchWithRange: 1,
	hasNoCacheStructureTests: true,
	skipsPrimaryKeyErrorTestsOfGetRow: false,
	hasBulkUpdateTest: false,
	csvTests: 'none',
	hasInAndBetweenFilterTests: false,
	hasMasterPassword: false,
});
