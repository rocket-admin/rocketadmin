export class TrustedHeaderLoginDs {
	email: string;
	/** When true, an unknown email makes a new user. */
	autoCreateUsers?: boolean;
	ipAddress?: string;
	userAgent?: string;
}
