import { CanActivate, Injectable, NotFoundException } from '@nestjs/common';
import { isSaaS } from '../helpers/app/is-saas.js';

// Hides a route in the SaaS mode. The caller gets the same 404 as for an unknown route.
@Injectable()
export class SelfHostedOnlyGuard implements CanActivate {
	canActivate(): boolean {
		if (isSaaS()) {
			throw new NotFoundException();
		}
		return true;
	}
}
