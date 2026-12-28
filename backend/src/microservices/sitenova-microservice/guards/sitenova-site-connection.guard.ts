import { CanActivate, ExecutionContext, ForbiddenException, Inject, Injectable, Logger } from '@nestjs/common';
import { Request } from 'express';
import { IGlobalDatabaseContext } from '../../../common/application/global-database-context.interface.js';
import { BaseType } from '../../../common/data-injection.tokens.js';
import { Messages } from '../../../exceptions/text/messages.js';

// Plan 13 Step 2a: the generated-site data API serves only a connection that backs a generated site.
// Such a connection has a site_runtime_policy. All other connections get a 403 before the handler
// opens the customer database. An unknown connection id gets the same answer.
//
// This guard checks only that the policy is present. It does not apply the rules in the policy:
// universal-backend does that. A request with no connection id passes: the route handler refuses it.
@Injectable()
export class SitenovaSiteConnectionGuard implements CanActivate {
	private readonly logger = new Logger(SitenovaSiteConnectionGuard.name);

	constructor(
		@Inject(BaseType.GLOBAL_DB_CONTEXT)
		private readonly _dbContext: IGlobalDatabaseContext,
	) {}

	async canActivate(context: ExecutionContext): Promise<boolean> {
		const request = context.switchToHttp().getRequest<Request>();
		const connectionId = request.params?.connectionId as string | undefined;
		if (!connectionId) {
			return true;
		}
		if (!(await this._dbContext.connectionRepository.getConnectionSiteRuntimePolicy(connectionId))) {
			// The log line finds a live site that the policy backfill missed. The id is raw input here,
			// so JSON.stringify escapes its control characters.
			this.logger.warn(`Site API DENIED (no site runtime policy): connection=${JSON.stringify(connectionId)}`);
			throw new ForbiddenException(Messages.CONNECTION_IS_NOT_A_SITE);
		}
		return true;
	}
}
