import baseConfig from './ava.config.mjs';

// The AVA configuration for `test/ava-tests/saas-tests/`. Use it through `pnpm test-saas`.
//
// A saas test registers its user through the saas service. That service makes the user in the
// database of the backend container. Thus the test must use the same database, and this
// configuration does not load `_setup-worker-db.mjs`. With a database for each worker, the
// application of the test does not find the user and each request gets 401.
//
// These tests need a stack with the saas service and a backend in the saas mode. That is the
// full stack of the `sitenova` repository.
export default {
	...baseConfig,
	require: ['./_force-exit.mjs'],
	files: ['test/ava-tests/saas-tests/**'],
};
