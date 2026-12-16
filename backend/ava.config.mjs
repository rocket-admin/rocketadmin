const concurrencyFromEnv = Number.parseInt(process.env.AVA_CONCURRENCY ?? '', 10);

export default {
	require: ['./_setup-worker-db.mjs', './_force-exit.mjs'],
	// The files of `saas-tests/` are not in this configuration. They use the database of the
	// backend container, and `_setup-worker-db.mjs` gives each worker its own database. Run them
	// with `pnpm test-saas` (`ava.saas.config.mjs`).
	files: ['test/ava-tests/**', '!test/ava-tests/saas-tests/**'],
	typescript: {
		extensions: ['ts'],
		rewritePaths: {
			'src/': 'dist/src/',
			'test/': 'dist/test/',
		},
		compile: false,
	},
	workerThreads: false,
	verbose: true,
	timeout: '5m',
	failFast: false,
	concurrency: Number.isFinite(concurrencyFromEnv) && concurrencyFromEnv > 0 ? concurrencyFromEnv : 3,
};
