import { LRUStorage } from '@rocketadmin/shared-code/dist/src/caching/lru-storage.js';
import { ConnectionParams } from '@rocketadmin/shared-code/dist/src/data-access-layer/shared/data-structures/connections-params.ds.js';
import test from 'ava';
import {
	decideStoredSecretsUse,
	isConnectionTargetChanged,
	isPasswordOptional,
} from '../../../src/entities/connection/utils/stored-secrets-target.util.js';
import { Messages } from '../../../src/exceptions/text/messages.js';

// Unit tests for the rule of GHSA-p6hp-q8fv-892f: stored secrets go only to the stored target.

const STORED_DIRECT = { host: 'db.example.com', port: 5432, ssh: false, sshHost: null, sshPort: null };
const STORED_SSH = { host: 'db.internal', port: 5432, ssh: true, sshHost: 'bastion.example.com', sshPort: 22 };
const ATTACKER_SSH = { ssh: true, sshHost: 'attacker.example.com', sshPort: 22 };

test('target: the same host, port and SSH settings are not a change', (t) => {
	t.false(isConnectionTargetChanged({ ...STORED_DIRECT }, STORED_DIRECT));
	t.false(isConnectionTargetChanged({ ...STORED_SSH }, STORED_SSH));
});

test('target: null and undefined are the same value', (t) => {
	t.false(isConnectionTargetChanged({ host: 'db.example.com', port: 5432 }, STORED_DIRECT));
	t.false(isConnectionTargetChanged({ host: undefined, port: undefined }, { host: null, port: null }));
});

test('target: the SSH host and port do not count when SSH is off', (t) => {
	t.false(isConnectionTargetChanged({ ...STORED_DIRECT, sshHost: 'x.example.com', sshPort: 2222 }, STORED_DIRECT));
});

test('target: a new host or a new port is a change', (t) => {
	t.true(isConnectionTargetChanged({ ...STORED_DIRECT, host: 'other.example.com' }, STORED_DIRECT));
	t.true(isConnectionTargetChanged({ ...STORED_DIRECT, port: 5433 }, STORED_DIRECT));
});

test('target: SSH on or off is a change', (t) => {
	t.true(isConnectionTargetChanged({ ...STORED_DIRECT, ...ATTACKER_SSH }, STORED_DIRECT));
	t.true(isConnectionTargetChanged({ ...STORED_SSH, ssh: false }, STORED_SSH));
});

test('target: a new SSH host or a new SSH port is a change', (t) => {
	t.true(isConnectionTargetChanged({ ...STORED_SSH, sshHost: 'attacker.example.com' }, STORED_SSH));
	t.true(isConnectionTargetChanged({ ...STORED_SSH, sshPort: 2222 }, STORED_SSH));
});

test('target: a new type is a change, but `mysql` and `mysql2` are the same type', (t) => {
	const stored = { ...STORED_DIRECT, type: 'postgres' };
	t.false(isConnectionTargetChanged({ ...stored }, stored));
	t.true(isConnectionTargetChanged({ ...stored, type: 'mongodb' }, stored));
	t.true(isConnectionTargetChanged({ ...stored, type: 'redis' }, stored));
	t.false(isConnectionTargetChanged({ ...STORED_DIRECT, type: 'mysql2' }, { ...STORED_DIRECT, type: 'mysql' }));
});

test('target: a new `authSource` or a new `sid` is a change', (t) => {
	const stored = { ...STORED_DIRECT, type: 'mongodb', authSource: 'admin', sid: null };
	t.false(isConnectionTargetChanged({ ...stored, sid: '' }, stored));
	t.true(
		isConnectionTargetChanged(
			{ ...stored, authSource: '$external&authMechanism=PLAIN&proxyHost=attacker.example&proxyPort=1080' },
			stored,
		),
	);
	t.true(isConnectionTargetChanged({ ...stored, sid: 'other' }, stored));
});

test('decision: a new type on the stored host without a password is refused', (t) => {
	const stored = { ...STORED_DIRECT, type: 'postgres' };
	const decision = decideStoredSecretsUse(
		{ ...STORED_DIRECT, type: 'mongodb', authSource: '$external&authMechanism=PLAIN&proxyHost=attacker.example' },
		stored,
	);
	t.is(decision.error, Messages.PASSWORD_MISSING);
	t.false(decision.keepStoredPassword);
});

test('password is optional only for agent types and for a Redis connection with a Redis URL', (t) => {
	t.true(isPasswordOptional('agent_postgres', undefined));
	t.true(isPasswordOptional('redis', 'redis://cache.example.com:6379'));
	t.true(isPasswordOptional('redis', 'rediss://cache.example.com:6379'));
	t.false(isPasswordOptional('redis', 'cache.example.com'));
	t.false(isPasswordOptional('postgres', 'redis://a'));
	t.false(isPasswordOptional('mysql', 'redis://a'));
	t.false(isPasswordOptional(undefined, 'redis://a'));
});

test('decision: the same target keeps the stored secrets', (t) => {
	t.deepEqual(decideStoredSecretsUse({ ...STORED_SSH, type: 'postgres' }, { ...STORED_SSH, type: 'postgres' }), {
		error: null,
		keepStoredPassword: true,
		keepStoredSshKey: true,
	});
});

test('decision: a new SSH server without a password is refused (report path 1)', (t) => {
	const decision = decideStoredSecretsUse(
		{ ...STORED_DIRECT, ...ATTACKER_SSH, type: 'postgres', privateSSHKey: 'key' },
		STORED_DIRECT,
	);
	t.is(decision.error, Messages.PASSWORD_MISSING);
	t.false(decision.keepStoredPassword);
});

test('decision: a Redis URL host with a type that is not Redis is refused (report path 2)', (t) => {
	const decision = decideStoredSecretsUse(
		{ ...ATTACKER_SSH, type: 'postgres', host: 'redis://a', port: 5432, privateSSHKey: 'key' },
		STORED_DIRECT,
	);
	t.is(decision.error, Messages.PASSWORD_MISSING);
});

test('decision: a Redis connection with a Redis URL and a new target loses the stored password', (t) => {
	const decision = decideStoredSecretsUse(
		{ ...ATTACKER_SSH, type: 'redis', host: 'redis://a', port: 6379, privateSSHKey: 'key' },
		STORED_DIRECT,
	);
	t.deepEqual(decision, { error: null, keepStoredPassword: false, keepStoredSshKey: false });
});

test('decision: an agent type with a new target loses the stored password', (t) => {
	const decision = decideStoredSecretsUse({ type: 'agent_postgres' }, STORED_DIRECT);
	t.deepEqual(decision, { error: null, keepStoredPassword: false, keepStoredSshKey: false });
});

test('decision: a new host behind the stored SSH server needs the SSH key again', (t) => {
	const decision = decideStoredSecretsUse(
		{ ...STORED_SSH, host: 'other.internal', type: 'postgres', password: 'own-password' },
		STORED_SSH,
	);
	t.is(decision.error, Messages.SSH_PASSWORD_MISSING);
	t.false(decision.keepStoredSshKey);
});

test('decision: a new target with its own secrets is accepted and does not keep the stored secrets', (t) => {
	const decision = decideStoredSecretsUse(
		{ ...STORED_DIRECT, ...ATTACKER_SSH, type: 'postgres', password: 'own-password', privateSSHKey: 'own-key' },
		STORED_DIRECT,
	);
	t.deepEqual(decision, { error: null, keepStoredPassword: false, keepStoredSshKey: false });
});

function makeParams(overrides: Partial<ConnectionParams>): ConnectionParams {
	return {
		id: 'aaaaaaaa',
		title: null,
		type: 'postgres',
		host: 'db.example.com',
		port: 5432,
		username: 'postgres',
		password: 'right-password',
		database: 'postgres',
		ssh: false,
		privateSSHKey: null,
		sshHost: null,
		sshPort: null,
		sshUsername: null,
		ssl: false,
		cert: null,
		azure_encryption: false,
		signing_key: 'signing-key',
		authSource: null,
		isTestConnection: false,
		...overrides,
	};
}

test('cache key: the same parameters and secrets give the same key', (t) => {
	t.is(LRUStorage.getConnectionIdentifier(makeParams({})), LRUStorage.getConnectionIdentifier(makeParams({})));
	t.is(
		LRUStorage.getConnectionIdentifier(makeParams({ id: 'bbbbbbbb' })),
		LRUStorage.getConnectionIdentifier(makeParams({})),
	);
});

test('cache key: a different password does not get the cached client of the same address', (t) => {
	t.not(
		LRUStorage.getConnectionIdentifier(makeParams({ password: 'wrong-password' })),
		LRUStorage.getConnectionIdentifier(makeParams({})),
	);
});

test('cache key: the key does not contain the secrets', (t) => {
	const key = LRUStorage.getConnectionIdentifier(
		makeParams({ ssh: true, sshHost: 'bastion.example.com', sshPort: 22, privateSSHKey: 'the-ssh-key' }),
	);
	t.false(key.includes('right-password'));
	t.false(key.includes('the-ssh-key'));
});

test('cache key: an SSH connection with a different SSH server, key or password gets a different key', (t) => {
	const stored = makeParams({
		ssh: true,
		sshHost: 'bastion.example.com',
		sshPort: 22,
		sshUsername: 'tunnel',
		privateSSHKey: 'the-ssh-key',
	});
	const storedKey = LRUStorage.getConnectionIdentifier(stored);
	t.is(LRUStorage.getConnectionIdentifier({ ...stored }), storedKey);
	t.not(LRUStorage.getConnectionIdentifier({ ...stored, sshHost: 'attacker.example.com' }), storedKey);
	t.not(LRUStorage.getConnectionIdentifier({ ...stored, sshPort: 2222 }), storedKey);
	t.not(LRUStorage.getConnectionIdentifier({ ...stored, privateSSHKey: 'other-key' }), storedKey);
	t.not(LRUStorage.getConnectionIdentifier({ ...stored, password: 'wrong-password' }), storedKey);
});
