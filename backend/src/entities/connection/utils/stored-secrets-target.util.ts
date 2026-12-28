import { isRedisConnectionUrl } from '@rocketadmin/shared-code/dist/src/data-access-layer/shared/create-data-access-object.js';
import { ConnectionTypesEnum } from '@rocketadmin/shared-code/dist/src/shared/enums/connection-types-enum.js';
import { Messages } from '../../../exceptions/text/messages.js';
import { isConnectionTypeAgent } from '../../../helpers/is-connection-entity-agent.js';

export interface ConnectionTarget {
	host?: string | null;
	port?: number | null;
	ssh?: boolean | null;
	sshHost?: string | null;
	sshPort?: number | null;
}

export interface RequestedConnectionParameters extends ConnectionTarget {
	type?: string | null;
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

function isSameValue(a: unknown, b: unknown): boolean {
	return (a ?? null) === (b ?? null);
}
