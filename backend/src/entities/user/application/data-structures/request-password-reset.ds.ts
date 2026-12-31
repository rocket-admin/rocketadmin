// Input of RequestResetUserPasswordUseCase. Deliberately a DS that the controllers construct field
// by field (never the raw request body). Only the /saas/* microservice bridge sets `suppressEmail` and
// `verificationLinkBase`. With them, a public caller could get the reset token or choose its page.
// The global ValidationPipe does not strip unknown body properties.
export class RequestPasswordResetDs {
	email: string;
	companyId: string;
	/** Bridge-only link prefix (see ValidationHelper.resolveEmailVerificationLinkBase). */
	verificationLinkBase?: string;
	/** Bridge-only (plan 15 Phase 2): skip the send and return the email payload instead. */
	suppressEmail?: boolean;
}
