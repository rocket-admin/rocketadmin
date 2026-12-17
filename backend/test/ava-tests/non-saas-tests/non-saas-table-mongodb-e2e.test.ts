import { defineDocumentTableE2eTests } from '../../suites/document-table-e2e.suite.js';

// The table e2e tests for MongoDB. The tests are in `test/suites/document-table-e2e.suite.ts`.
defineDocumentTableE2eTests({
	connection: (data) => data.mongoDbConnection,
	primaryKey: '_id',
	sortColumn: '_id',
	searchedRowNumber: 5,
	rowNumbers: {
		descPage1: [0, 1],
		ascPage1: [0, 1],
		descPage2PerPage3: [3, 4],
		searchDescPage1: [0, 21],
		searchDescPage2: 37,
	},
	newRowPrimaryKey: undefined,
	invalidPrimaryKey: { status: 500, field: 'originalMessage', text: 'Invalid object id format' },
	bulkDeleteRowIndexes: [0, 9, 31],
	hasCsvImportTest: false,
});
