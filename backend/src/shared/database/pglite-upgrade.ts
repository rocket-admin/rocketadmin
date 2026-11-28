import fs from 'node:fs';
import path from 'node:path';

/**
 * Automatic upgrade of a PGlite data directory after a Postgres major version change.
 *
 * Each PGlite minor release can ship a new Postgres major version. PGlite 0.3 and 0.4 use
 * Postgres 17, PGlite 0.5 uses Postgres 18. The new engine cannot open the old files.
 * A wrong engine can also damage the files, so this module reads `PG_VERSION` from the disk
 * before an engine opens the directory.
 *
 * The upgrade dumps the old data with the old engine and `pg_dump`, then restores the dump
 * into the current engine. All work occurs inside the data directory. In Docker, the data
 * directory is usually a volume mount point, and the process cannot write to its parent.
 *
 * When you update `@electric-sql/pglite` to a new Postgres major version, do these steps:
 *
 * - Add the old engine and its `pglite-tools` as npm aliases, for example `pglite-pg18`.
 * - Add the old major version to `LEGACY_ENGINES`.
 * - Change `CURRENT_PG_MAJOR`. A unit test fails until this value is correct.
 */

export const CURRENT_PG_MAJOR = '18';

/** The staging directory of an upgrade. Its name starts with a dot, so the copy step skips it. */
export const STAGE_DIR_NAME = '.pglite-upgrade';
/** The prefix of the backup directories. Each backup keeps the files of the old major version. */
export const BACKUP_DIR_PREFIX = '.pglite-backup-pg';

const STATE_FILE = 'state.json';

type UpgradePhase = 'restored' | 'swapping';

interface UpgradeState {
	phase: UpgradePhase;
	fromMajor: string;
	backupDirName: string;
}

export interface PgliteLike {
	query<T>(sql: string): Promise<{ rows: Array<T> }>;
	exec(sql: string): Promise<unknown>;
	close(): Promise<void>;
}

export interface PgliteEngine {
	open(dataDir: string): Promise<PgliteLike>;
	dump?(db: PgliteLike): Promise<string>;
}

export interface PgliteUpgradeOptions {
	currentMajor: string;
	current: () => Promise<PgliteEngine>;
	legacy: Record<string, () => Promise<PgliteEngine>>;
	log?: (message: string) => void;
}

export const LEGACY_ENGINES: Record<string, () => Promise<PgliteEngine>> = {
	// PGlite 0.4.x. Data that PGlite 0.3 wrote is in the `template1` database, and this dump does not include it.
	'17': async () => {
		const { PGlite } = await import('pglite-pg17');
		const { uuid_ossp } = await import('pglite-pg17/contrib/uuid_ossp');
		const { pgDump } = await import('pglite-tools-pg17/pg_dump');
		return {
			open: (dataDir) => PGlite.create({ dataDir, extensions: { uuid_ossp } }) as Promise<PgliteLike>,
			dump: async (db) => (await pgDump({ pg: db as any })).text(),
		};
	},
};

export async function loadCurrentEngine(): Promise<PgliteEngine> {
	const { PGlite } = await import('@electric-sql/pglite');
	const { uuid_ossp } = await import('@electric-sql/pglite/contrib/uuid_ossp');
	return {
		open: (dataDir) => PGlite.create({ dataDir, extensions: { uuid_ossp } }) as Promise<PgliteLike>,
	};
}

/** The Postgres major version in `PG_VERSION`, or null when the file does not exist. Other errors go to the caller. */
export function readPgMajor(dataDir: string): string | null {
	try {
		return fs.readFileSync(path.join(dataDir, 'PG_VERSION'), 'utf8').trim();
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
			return null;
		}
		throw e;
	}
}

/**
 * Upgrades the data directory to the Postgres major version of the installed PGlite.
 * The function does nothing when the directory is absent, empty or already current.
 * It throws when it cannot upgrade. The caller must stop the process on an error,
 * because a start on an empty database opens `/selfhosted/initial-user` to all clients.
 */
export async function upgradePgliteDataDirIfNeeded(
	dataDir: string,
	options: PgliteUpgradeOptions = {
		currentMajor: CURRENT_PG_MAJOR,
		current: loadCurrentEngine,
		legacy: LEGACY_ENGINES,
	},
): Promise<void> {
	const log = options.log ?? ((message: string) => console.info(`[pglite-upgrade] ${message}`));
	const stageDir = path.join(dataDir, STAGE_DIR_NAME);

	const state = readState(stageDir);
	if (state) {
		log(`Found an upgrade from Postgres ${state.fromMajor} in phase "${state.phase}". The upgrade continues.`);
		swapIn(dataDir, stageDir, state);
		log(`The upgrade is complete. The old files are in ${path.join(dataDir, state.backupDirName)}.`);
		return;
	}
	if (fs.existsSync(stageDir)) {
		log('Found an incomplete upgrade without a restored database. The upgrade starts again.');
		fs.rmSync(stageDir, { recursive: true, force: true });
	}

	const fromMajor = readPgMajor(dataDir);
	if (!fromMajor || fromMajor === options.currentMajor) {
		return;
	}

	const loadLegacy = options.legacy[fromMajor];
	if (!loadLegacy) {
		throw new Error(
			`The PGlite data directory ${dataDir} uses Postgres ${fromMajor}. ` +
				`This version of RocketAdmin uses Postgres ${options.currentMajor} and cannot upgrade from Postgres ${fromMajor}.`,
		);
	}

	log(`The data directory uses Postgres ${fromMajor}. The upgrade to Postgres ${options.currentMajor} starts.`);
	const copyDir = path.join(stageDir, 'old');
	const newDir = path.join(stageDir, 'new');
	fs.mkdirSync(stageDir, { recursive: true });
	copyDataEntries(dataDir, copyDir);

	const legacyEngine = await loadLegacy();
	if (!legacyEngine.dump) {
		throw new Error(`The legacy PGlite engine for Postgres ${fromMajor} cannot dump data`);
	}
	const oldDb = await legacyEngine.open(copyDir);
	let dumpSql: string;
	let oldCounts: Map<string, number>;
	try {
		oldCounts = await countRows(oldDb);
		if (!oldCounts.has('"public"."migrations"')) {
			throw new Error(
				`The PGlite data directory ${dataDir} has no "migrations" table in the "postgres" database. ` +
					'PGlite 0.3 kept the data in the "template1" database, and the automatic upgrade does not support it. ' +
					'The files did not change.',
			);
		}
		dumpSql = await legacyEngine.dump(oldDb);
	} finally {
		await oldDb.close();
	}
	log(`The dump is ready: ${oldCounts.size} tables, ${dumpSql.length} bytes.`);

	const currentEngine = await options.current();
	const newDb = await currentEngine.open(newDir);
	try {
		await newDb.exec(dumpSql);
	} finally {
		await newDb.close();
	}

	const checkDb = await currentEngine.open(newDir);
	try {
		assertSameCounts(oldCounts, await countRows(checkDb));
	} finally {
		await checkDb.close();
	}
	if (readPgMajor(newDir) !== options.currentMajor) {
		throw new Error(`The restored data directory does not use Postgres ${options.currentMajor}`);
	}

	fs.rmSync(copyDir, { recursive: true, force: true });
	const newState: UpgradeState = {
		phase: 'restored',
		fromMajor,
		backupDirName: `${BACKUP_DIR_PREFIX}${fromMajor}-${new Date().toISOString().replace(/[:.]/g, '-')}`,
	};
	writeState(stageDir, newState);
	swapIn(dataDir, stageDir, newState);
	log(`The upgrade is complete. The old files are in ${path.join(dataDir, newState.backupDirName)}.`);
}

/**
 * Moves the old files into the backup directory, then moves the restored files into the data directory.
 * The state file records the phase, so a restart after a crash continues at the correct step.
 */
function swapIn(dataDir: string, stageDir: string, state: UpgradeState): void {
	const newDir = path.join(stageDir, 'new');
	const backupDir = path.join(dataDir, state.backupDirName);

	if (state.phase === 'restored') {
		fs.mkdirSync(backupDir, { recursive: true });
		for (const entry of listDataEntries(dataDir)) {
			fs.renameSync(path.join(dataDir, entry), path.join(backupDir, entry));
		}
		state.phase = 'swapping';
		writeState(stageDir, state);
	}

	for (const entry of listDataEntries(newDir)) {
		fs.renameSync(path.join(newDir, entry), path.join(dataDir, entry));
	}
	fs.rmSync(stageDir, { recursive: true, force: true });
}

/** The Postgres entries of a directory. Entries that start with `.pglite-` belong to this module. */
function listDataEntries(dir: string): Array<string> {
	if (!fs.existsSync(dir)) {
		return [];
	}
	return fs.readdirSync(dir).filter((entry) => !entry.startsWith('.pglite-'));
}

function copyDataEntries(fromDir: string, toDir: string): void {
	fs.mkdirSync(toDir, { recursive: true });
	for (const entry of listDataEntries(fromDir)) {
		fs.cpSync(path.join(fromDir, entry), path.join(toDir, entry), { recursive: true });
	}
	// A crash can leave a lock file. The old engine does not need it in the copy.
	fs.rmSync(path.join(toDir, 'postmaster.pid'), { force: true });
}

async function countRows(db: PgliteLike): Promise<Map<string, number>> {
	const tables = await db.query<{ schemaname: string; tablename: string }>(
		`SELECT schemaname, tablename FROM pg_catalog.pg_tables
		 WHERE schemaname NOT IN ('pg_catalog', 'information_schema') ORDER BY 1, 2`,
	);
	const counts = new Map<string, number>();
	for (const { schemaname, tablename } of tables.rows) {
		const name = `${quoteIdent(schemaname)}.${quoteIdent(tablename)}`;
		const result = await db.query<{ count: string | number }>(`SELECT count(*) AS count FROM ${name}`);
		counts.set(name, Number(result.rows[0].count));
	}
	return counts;
}

function assertSameCounts(expected: Map<string, number>, actual: Map<string, number>): void {
	for (const [table, count] of expected) {
		if (actual.get(table) !== count) {
			throw new Error(
				`The restored table ${table} has ${actual.get(table) ?? 'no'} rows, but the old table has ${count} rows`,
			);
		}
	}
}

function quoteIdent(identifier: string): string {
	return `"${identifier.replace(/"/g, '""')}"`;
}

function readState(stageDir: string): UpgradeState | null {
	try {
		return JSON.parse(fs.readFileSync(path.join(stageDir, STATE_FILE), 'utf8')) as UpgradeState;
	} catch (_e) {
		return null;
	}
}

function writeState(stageDir: string, state: UpgradeState): void {
	const file = path.join(stageDir, STATE_FILE);
	fs.writeFileSync(`${file}.tmp`, JSON.stringify(state));
	fs.renameSync(`${file}.tmp`, file);
}
