import { BadRequestException, ForbiddenException, HttpStatus, Inject, Injectable, Scope } from '@nestjs/common';
import AbstractUseCase from '../../../common/abstract-use.case.js';
import { IGlobalDatabaseContext } from '../../../common/application/global-database-context.interface.js';
import { BaseType } from '../../../common/data-injection.tokens.js';
import { ConnectionNotFoundException } from '../../../exceptions/custom-exceptions/connection-not-found-exception.js';
import { Messages } from '../../../exceptions/text/messages.js';
import { Encryptor } from '../../../helpers/encryption/encryptor.js';
import { ValidateConnectionMasterPasswordDs } from '../application/data-structures/validate-connection-master-password.ds.js';
import { ValidationResultRo } from '../application/dto/validation-result.ro.js';
import { ConnectionEntity } from '../connection.entity.js';
import { IValidateConnectionMasterPassword } from './use-cases.interfaces.js';

@Injectable({ scope: Scope.REQUEST })
export class ValidateConnectionMasterPasswordUseCase
	extends AbstractUseCase<ValidateConnectionMasterPasswordDs, ValidationResultRo>
	implements IValidateConnectionMasterPassword
{
	constructor(
		@Inject(BaseType.GLOBAL_DB_CONTEXT)
		protected _dbContext: IGlobalDatabaseContext,
	) {
		super();
	}
	protected async implementation(
		validateConnectionMasterPasswordData: ValidateConnectionMasterPasswordDs,
	): Promise<ValidationResultRo> {
		const { connectionId, masterPassword, userId } = validateConnectionMasterPasswordData;
		// Only a member of a group of the connection can check a master password.
		// An unknown id gets the same answer, so the route does not show which ids exist.
		const isMember = await this._dbContext.connectionRepository.isUserFromConnection(userId, connectionId);
		if (!isMember) {
			throw new ForbiddenException(Messages.DONT_HAVE_PERMISSIONS);
		}
		const connection: ConnectionEntity | null = await this._dbContext.connectionRepository.findOne({
			where: { id: connectionId },
		});

		if (!connection) {
			throw new ConnectionNotFoundException(HttpStatus.INTERNAL_SERVER_ERROR);
		}

		if (!connection.masterEncryption) {
			throw new BadRequestException(Messages.CONNECTION_NOT_ENCRYPTED);
		}

		if (!connection.master_hash) {
			throw new BadRequestException(Messages.CONNECTION_MASTER_PASSWORD_NOT_SET);
		}

		const isMasterPasswordValid = await Encryptor.verifyUserPassword(masterPassword, connection.master_hash);
		return { isValid: isMasterPasswordValid };
	}
}
