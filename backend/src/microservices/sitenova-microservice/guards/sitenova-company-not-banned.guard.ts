import { CanActivate, ExecutionContext, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { Request } from 'express';
import { IGlobalDatabaseContext } from '../../../common/application/global-database-context.interface.js';
import { BaseType } from '../../../common/data-injection.tokens.js';
import { Messages } from '../../../exceptions/text/messages.js';

// Plan 108: the generated-site data API refuses a connection of a banned company. The guard is on
// the whole controller, so it runs before the read guard and the end-user guard. A request with no
// connection id passes: the route handler refuses it with its own error.
@Injectable()
export class SitenovaCompanyNotBannedGuard implements CanActivate {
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
		if (await this._dbContext.companyInfoRepository.findBannedAtByConnectionId(connectionId)) {
			throw new ForbiddenException(Messages.COMPANY_BANNED);
		}
		return true;
	}
}
