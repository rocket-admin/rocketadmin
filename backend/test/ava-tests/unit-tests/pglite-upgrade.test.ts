import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'ava';
import {
	BACKUP_DIR_PREFIX,
	CURRENT_PG_MAJOR,
	LEGACY_ENGINES,
	loadCurrentEngine,
	readPgMajor,
	STAGE_DIR_NAME,
	upgradePgliteDataDirIfNeeded,
} from '../../../src/shared/database/pglite-upgrade.js';

const silent = { log: () => undefined };
const defaults = { currentMajor: CURRENT_PG_MAJOR, current: loadCurrentEngine, legacy: LEGACY_ENGINES, ...silent };

function tempDir(): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), 'pglite-upgrade-'));
}

async function createPg17DataDir(dataDir: string): Promise<void> {
	const engine = await LEGACY_ENGINES['17']();
	const db = await engine.open(dataDir);
	await db.exec(`
		CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
		CREATE TYPE public.role_enum AS ENUM ('ADMIN', 'USER');
		CREATE TABLE public.company (id uuid DEFAULT uuid_generate_v4() PRIMARY KEY, name text);
		CREATE TABLE public."user" (
			id uuid DEFAULT uuid_generate_v4() PRIMARY KEY,
			email text NOT NULL,
			role public.role_enum NOT NULL DEFAULT 'USER',
			"companyId" uuid REFERENCES public.company(id) ON DELETE CASCADE
		);
		CREATE TABLE public.migrations (id serial PRIMARY KEY, name text NOT NULL);
		INSERT INTO public.company (id, name) VALUES ('11111111-1111-1111-1111-111111111111', 'Acme');
		INSERT INTO public."user" (email, role, "companyId")
			VALUES ('admin@example.com', 'ADMIN', '11111111-1111-1111-1111-111111111111'),
			       ('user@example.com', 'USER', '11111111-1111-1111-1111-111111111111');
		INSERT INTO public.migrations (name) VALUES ('Init1'), ('Next2');
	`);
	await db.close();
}

test('CURRENT_PG_MAJOR matches the Postgres version of the installed PGlite', async (t) => {
	const dataDir = tempDir();
	const db = await (await loadCurrentEngine()).open(dataDir);
	await db.close();
	t.is(readPgMajor(dataDir), CURRENT_PG_MAJOR);
});

test('a missing or empty data directory is left alone', async (t) => {
	const root = tempDir();
	await upgradePgliteDataDirIfNeeded(path.join(root, 'absent'), defaults);
	t.false(fs.existsSync(path.join(root, 'absent')));
	await upgradePgliteDataDirIfNeeded(root, defaults);
	t.deepEqual(fs.readdirSync(root), []);
});

test('a data directory of the current version is left alone', async (t) => {
	const dataDir = tempDir();
	const db = await (await loadCurrentEngine()).open(dataDir);
	await db.close();
	const before = fs.readdirSync(dataDir).sort();
	await upgradePgliteDataDirIfNeeded(dataDir, defaults);
	t.deepEqual(fs.readdirSync(dataDir).sort(), before);
});

test('a Postgres 17 data directory is upgraded with its data, and the old files are kept', async (t) => {
	const dataDir = tempDir();
	await createPg17DataDir(dataDir);
	t.is(readPgMajor(dataDir), '17');

	await upgradePgliteDataDirIfNeeded(dataDir, defaults);

	t.is(readPgMajor(dataDir), CURRENT_PG_MAJOR);
	t.false(fs.existsSync(path.join(dataDir, STAGE_DIR_NAME)));
	const backups = fs.readdirSync(dataDir).filter((entry) => entry.startsWith(`${BACKUP_DIR_PREFIX}17-`));
	t.is(backups.length, 1);
	t.is(readPgMajor(path.join(dataDir, backups[0])), '17');

	const db = await (await loadCurrentEngine()).open(dataDir);
	try {
		const users = await db.query<{ email: string; role: string; name: string }>(
			`SELECT u.email, u.role, c.name FROM public."user" u JOIN public.company c ON c.id = u."companyId" ORDER BY u.email`,
		);
		t.deepEqual(users.rows, [
			{ email: 'admin@example.com', role: 'ADMIN', name: 'Acme' },
			{ email: 'user@example.com', role: 'USER', name: 'Acme' },
		]);
		// The sequence, the uuid default and the foreign key survive the dump.
		await db.exec(`INSERT INTO public.migrations (name) VALUES ('Third3')`);
		const migrations = await db.query<{ id: number }>(`SELECT id FROM public.migrations WHERE name = 'Third3'`);
		t.is(migrations.rows[0].id, 3);
		await db.exec(`INSERT INTO public."user" (email) VALUES ('new@example.com')`);
		await t.throwsAsync(() =>
			db.exec(`INSERT INTO public."user" (email, "companyId") VALUES ('x@example.com', uuid_generate_v4())`),
		);
	} finally {
		await db.close();
	}

	// A second start does nothing.
	await upgradePgliteDataDirIfNeeded(dataDir, defaults);
	t.is(fs.readdirSync(dataDir).filter((entry) => entry.startsWith(BACKUP_DIR_PREFIX)).length, 1);
});

test('an unknown old major version stops the start and leaves the files alone', async (t) => {
	const dataDir = tempDir();
	fs.writeFileSync(path.join(dataDir, 'PG_VERSION'), '15\n');
	const error = await t.throwsAsync(() => upgradePgliteDataDirIfNeeded(dataDir, defaults));
	t.regex(error.message, /cannot upgrade from Postgres 15/);
	t.deepEqual(fs.readdirSync(dataDir), ['PG_VERSION']);
});

test('a restart after a crash in the swap step completes the upgrade', async (t) => {
	const dataDir = tempDir();
	await createPg17DataDir(dataDir);

	// Simulate a crash after the restore: the stage holds the new database and a "restored" state.
	const stageDir = path.join(dataDir, STAGE_DIR_NAME);
	const newDir = path.join(stageDir, 'new');
	fs.mkdirSync(stageDir);
	const engine = await loadCurrentEngine();
	const fresh = await engine.open(newDir);
	await fresh.exec(`CREATE TABLE public.marker (v text); INSERT INTO public.marker VALUES ('restored');`);
	await fresh.close();
	const backupDirName = `${BACKUP_DIR_PREFIX}17-crash`;
	fs.writeFileSync(
		path.join(stageDir, 'state.json'),
		JSON.stringify({ phase: 'restored', fromMajor: '17', backupDirName }),
	);

	await upgradePgliteDataDirIfNeeded(dataDir, defaults);

	t.is(readPgMajor(dataDir), CURRENT_PG_MAJOR);
	t.is(readPgMajor(path.join(dataDir, backupDirName)), '17');
	t.false(fs.existsSync(stageDir));
	const db = await engine.open(dataDir);
	try {
		t.deepEqual((await db.query<{ v: string }>('SELECT v FROM public.marker')).rows, [{ v: 'restored' }]);
	} finally {
		await db.close();
	}
});

test('a stage without a state file is removed and the upgrade starts again', async (t) => {
	const dataDir = tempDir();
	await createPg17DataDir(dataDir);
	fs.mkdirSync(path.join(dataDir, STAGE_DIR_NAME, 'old'), { recursive: true });
	fs.writeFileSync(path.join(dataDir, STAGE_DIR_NAME, 'old', 'junk'), 'x');

	await upgradePgliteDataDirIfNeeded(dataDir, defaults);

	t.is(readPgMajor(dataDir), CURRENT_PG_MAJOR);
	t.false(fs.existsSync(path.join(dataDir, STAGE_DIR_NAME)));
});

test('a Postgres 17 directory without a migrations table stops the start and keeps the files', async (t) => {
	const dataDir = tempDir();
	const db = await (await LEGACY_ENGINES['17']()).open(dataDir);
	await db.close();
	const error = await t.throwsAsync(() => upgradePgliteDataDirIfNeeded(dataDir, defaults));
	t.regex(error.message, /no "migrations" table/);
	t.is(readPgMajor(dataDir), '17');
	t.is(fs.readdirSync(dataDir).filter((entry) => entry.startsWith(BACKUP_DIR_PREFIX)).length, 0);
});
