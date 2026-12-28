import { Inject, Injectable, InternalServerErrorException } from '@nestjs/common';
import crypto from 'crypto';
import { IGlobalDatabaseContext } from '../../../common/application/global-database-context.interface.js';
import { BaseType } from '../../../common/data-injection.tokens.js';
import { Encryptor } from '../../../helpers/encryption/encryptor.js';
import { appConfig } from '../../../shared/config/app-config.js';

// Provisions a per-connection HS256 signing key for the tokens of generated-site end-users (site
// visitors). The core does not sign or verify these tokens: universal-backend does. It gets the key
// through the internal connection-credentials endpoint.
//
// When the connection belongs to a company (SaaS), the key is a company-scoped UserSecret. It is
// encrypted at rest with the app key. It has no master-password layer, so it decrypts unattended.
// A rotation/deletion of it invalidates every token for that site. When the connection has NO
// company (self-hosted / single-tenant), we deterministically DERIVE the key from the platform
// secret per connection instead. UserSecret requires a companyId, so storage is not an option there.
@Injectable()
export class SitenovaEndUserAuthService {
	constructor(
		@Inject(BaseType.GLOBAL_DB_CONTEXT)
		private readonly _dbContext: IGlobalDatabaseContext,
	) {}

	// Exposes the signing key to the internal (microservice-JWT) connection-credentials endpoint,
	// so the universal-backend service can sign/verify the same end-user tokens locally.
	public async getEndUserSigningKey(connectionId: string): Promise<string> {
		return await this.getOrCreateSigningKey(connectionId);
	}

	private secretSlug(connectionId: string): string {
		return `sitenova:enduser-jwt:${connectionId}`;
	}

	private async resolveCompanyIdOrNull(connectionId: string): Promise<string | null> {
		const connection = await this._dbContext.connectionRepository.findOne({
			where: { id: connectionId },
			relations: { company: true },
		});
		return connection?.company?.id ?? null;
	}

	// Deterministic per-connection key for connections with no company. HMAC of the platform secret
	// keeps it distinct from the raw JWT_SECRET and isolated per connection, with no storage needed.
	private deriveConnectionKey(connectionId: string): string {
		const base = appConfig.auth.jwtSecret;
		if (!base) {
			throw new InternalServerErrorException('No signing secret configured for SiteNova end-user tokens.');
		}
		return crypto.createHmac('sha256', base).update(`sitenova:enduser:${connectionId}`).digest('hex');
	}

	private async getOrCreateSigningKey(connectionId: string): Promise<string> {
		const companyId = await this.resolveCompanyIdOrNull(connectionId);
		if (!companyId) {
			return this.deriveConnectionKey(connectionId);
		}
		const slug = this.secretSlug(connectionId);
		const existing = await this._dbContext.userSecretRepository.findSecretBySlugAndCompanyId(slug, companyId);
		if (existing) {
			return Encryptor.decryptData(existing.encryptedValue);
		}
		// First use of this connection's key. Concurrent first uses all miss the read above. An example
		// is the universal-backend replicas, which all fetch a fresh site's credentials on its first page
		// load. So the insert is conflict-tolerant, and the key handed back is whichever row won. It is
		// never a locally generated key that the database did not keep.
		const secret = await this._dbContext.userSecretRepository.createSecretUnlessExists({
			slug,
			encryptedValue: Encryptor.encryptData(crypto.randomBytes(32).toString('hex')),
			companyId,
			expiresAt: null,
			masterEncryption: false,
			masterHash: null,
		});
		return Encryptor.decryptData(secret.encryptedValue);
	}
}
