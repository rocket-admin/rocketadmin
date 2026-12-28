import { isRedisConnectionUrl } from '@rocketadmin/shared-code/dist/src/data-access-layer/shared/create-data-access-object.js';
import { ConnectionTypesEnum } from '@rocketadmin/shared-code/dist/src/shared/enums/connection-types-enum.js';
import { Messages } from '../../../exceptions/text/messages.js';
import { isConnectionTypeAgent } from '../../../helpers/is-connection-entity-agent.js';

export interface ConnectionTarget {
	type?: string | null;
	host?: string | null;
	port?: number | null;
	ssh?: boolean | null;
	sshHost?: string | null;
	sshPort?: number | null;
	authSource?: string | null;
	sid?: string | null;
}

export interface RequestedConnectionParameters extends ConnectionTarget {
	password?: string | null;
	privateSSHKey?: string | null;
}

export interface StoredSecretsDecision {
	error: string | null;
	keepStoredPassword: boolean;
	keepStoredSshKey: boolean;
}

export function isConnectionTargetChanged(next: ConnectionTarget, stored: ConnectionTarget): boolean {
	if (!isSameValue(next.host, stored.host) || !isSameValue(next.port, stored.port)) {
		return true;
	}
	// The type selects the driver, and the driver decides how the password goes out. `authSource` and `sid`
	// become part of the address that the driver gets. A change of one of them is a change of the target.
	if (
		normalizeType(next.type) !== normalizeType(stored.type) ||
		!isSameValue(next.authSource, stored.authSource) ||
		!isSameValue(next.sid, stored.sid)
	) {
		return true;
	}
	if (Boolean(next.ssh) !== Boolean(stored.ssh)) {
		return true;
	}
	if (!next.ssh) {
		return false;
	}
	return !isSameValue(next.sshHost, stored.sshHost) || !isSameValue(next.sshPort, stored.sshPort);
}

export function isPasswordOptional(type: string | null | undefined, host: string | null | undefined): boolean {
	if (isConnectionTypeAgent(type ?? '')) {
		return true;
	}
	return type === ConnectionTypesEnum.redis && isRedisConnectionUrl(host ?? '');
}

export function decideStoredSecretsUse(
	next: RequestedConnectionParameters,
	stored: ConnectionTarget,
): StoredSecretsDecision {
	if (!isConnectionTargetChanged(next, stored)) {
		return { error: null, keepStoredPassword: true, keepStoredSshKey: true };
	}
	if (!next.password && !isPasswordOptional(next.type, next.host)) {
		return { error: Messages.PASSWORD_MISSING, keepStoredPassword: false, keepStoredSshKey: false };
	}
	if (next.ssh && !next.privateSSHKey && !isConnectionTypeAgent(next.type ?? '')) {
		return { error: Messages.SSH_PASSWORD_MISSING, keepStoredPassword: false, keepStoredSshKey: false };
	}
	return { error: null, keepStoredPassword: false, keepStoredSshKey: false };
}

// No value has three forms in a request: `undefined`, `null` and the empty string.
function isSameValue(a: unknown, b: unknown): boolean {
	return (a === '' ? null : (a ?? null)) === (b === '' ? null : (b ?? null));
}

// `mysql2` is the driver name of the `mysql` type. Both names mean the same connection type.
function normalizeType(type: string | null | undefined): string | null {
	if (!type) {
		return null;
	}
	return type === 'mysql2' ? 'mysql' : type;
}
