import { Messages } from '../../../src/exceptions/text/messages.js';
import { defineDocumentTableE2eTests } from '../../suites/document-table-e2e.suite.js';

// The table e2e tests for Redis. The tests are in `test/suites/document-table-e2e.suite.ts`.
defineDocumentTableE2eTests({
	connection: (data) => data.redisConnection,
	primaryKey: 'key',
	sortColumn: 'age',
	searchedRowNumber: 0,
	rowNumbers: {
		descPage1: [37, 21],
		ascPage1: null,
		descPage2PerPage3: null,
		searchDescPage1: [37, 21],
		searchDescPage2: 0,
	},
	newRowPrimaryKey: 'user_43',
	invalidPrimaryKey: { status: 400, field: 'message', text: Messages.ROW_PRIMARY_KEY_NOT_FOUND },
	bulkDeleteRowIndexes: [0, 1, 2],
	hasCsvImportTest: true,
});
