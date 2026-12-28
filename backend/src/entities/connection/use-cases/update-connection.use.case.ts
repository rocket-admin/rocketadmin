import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { HttpException } from '@nestjs/common/exceptions/http.exception.js';
import AbstractUseCase from '../../../common/abstract-use.case.js';
import { IGlobalDatabaseContext } from '../../../common/application/global-database-context.interface.js';
import { BaseType } from '../../../common/data-injection.tokens.js';
import { AmplitudeEventTypeEnum } from '../../../enums/amplitude-event-type.enum.js';
import { ConnectionNotFoundException } from '../../../exceptions/custom-exceptions/connection-not-found-exception.js';
import { MasterPasswordIncorrectException } from '../../../exceptions/custom-exceptions/master-password-incorrect-exception.js';
import { Messages } from '../../../exceptions/text/messages.js';
import { Constants } from '../../../helpers/constants/constants.js';
import { Encryptor } from '../../../helpers/encryption/encryptor.js';
import { isConnectionTypeAgent } from '../../../helpers/is-connection-entity-agent.js';
import { AmplitudeService } from '../../amplitude/amplitude.service.js';
import { UpdateConnectionDs } from '../application/data-structures/update-connection.ds.js';
import { CreatedConnectionDTO } from '../application/dto/created-connection.dto.js';
import { ConnectionEntity } from '../connection.entity.js';
import { buildCreatedConnectionDs } from '../utils/build-created-connection.ds.js';
import { isTestConnectionUtil } from '../utils/is-test-connection-util.js';
import { isConnectionTargetChanged } from '../utils/stored-secrets-target.util.js';
import { validateCreateConnectionData } from '../utils/validate-create-connection-data.js';
import { IUpdateConnection } from './use-cases.interfaces.js';

@Injectable()
export class UpdateConnectionUseCase
	extends AbstractUseCase<UpdateConnectionDs, Omit<CreatedConnectionDTO, 'groups'>>
	implements IUpdateConnection
{
	constructor(
		@Inject(BaseType.GLOBAL_DB_CONTEXT)
		protected _dbContext: IGlobalDatabaseContext,
		private readonly amplitudeService: AmplitudeService,
	) {
		super();
	}

	protected async implementation(
		updateConnectionData: UpdateConnectionDs,
	): Promise<Omit<CreatedConnectionDTO, 'groups'>> {
		const {
			update_info: { masterPwd, connectionId, authorId },
		} = updateConnectionData;
		let { connection_parameters } = updateConnectionData;
		await validateCreateConnectionData(updateConnectionData);

		const foundConnectionToUpdate = await this._dbContext.connectionRepository.findAndDecryptConnection(
			connectionId,
			masterPwd,
		);
		if (!foundConnectionToUpdate) {
			throw new ConnectionNotFoundException(HttpStatus.NOT_FOUND);
		}
		const testConnectionsHosts = Constants.getTestConnectionsHostNamesArr();

		if (testConnectionsHosts.includes(foundConnectionToUpdate.host ?? '')) {
			throw new HttpException(
				{
					message: Messages.TEST_CONNECTIONS_UPDATE_NOT_ALLOWED,
				},
				HttpStatus.BAD_REQUEST,
			);
		}

		this.checkPasswordRequired(foundConnectionToUpdate, updateConnectionData.connection_parameters);
		this.checkSshKeyRequired(foundConnectionToUpdate, updateConnectionData.connection_parameters);

		const booleanKeys = Object.entries(connection_parameters)
			.filter(([_, value]) => typeof value === 'boolean')
			.map(([key, _]) => key);

		const keysToKeep = ['title', 'schema', ...booleanKeys];
		const params = connection_parameters as unknown as Record<string, unknown>;
		connection_parameters = Object.keys(connection_parameters).reduce(
			(acc, key) => {
				const accRec = acc as unknown as Record<string, unknown>;
				// eslint-disable-next-line security/detect-object-injection
				if (params[key] || keysToKeep.includes(key)) {
					// eslint-disable-next-line security/detect-object-injection
					accRec[key] = params[key];
				}
				return acc;
			},
			{} as UpdateConnectionDs['connection_parameters'],
		);

		let updatedConnection: ConnectionEntity = Object.assign(foundConnectionToUpdate, connection_parameters);
		let connectionToken = null;
		if (isConnectionTypeAgent(updatedConnection.type)) {
			connectionToken = await this.renewOrCreateConnectionToken(updatedConnection.id);
			updatedConnection = this.clearNonRequiredConnectionAgentProperties(updatedConnection);
		}
		if (updatedConnection.masterEncryption && masterPwd) {
			if (updatedConnection.master_hash) {
				const isMasterPwdValid = await Encryptor.verifyUserPassword(masterPwd, updatedConnection.master_hash);
				if (!isMasterPwdValid) {
					throw new MasterPasswordIncorrectException();
				}
			}
			updatedConnection = Encryptor.encryptConnectionCredentials(updatedConnection, masterPwd);
			updatedConnection.master_hash = await Encryptor.hashUserPassword(masterPwd);
		}
		const savedConnection = await this._dbContext.connectionRepository.saveNewConnection(updatedConnection);
		const isTestConnection = isTestConnectionUtil(savedConnection);
		await this.amplitudeService.formAndSendLogRecord(
			isTestConnection ? AmplitudeEventTypeEnum.connectionUpdatedTest : AmplitudeEventTypeEnum.connectionUpdated,
			authorId,
		);
		return buildCreatedConnectionDs(savedConnection, connectionToken, masterPwd);
	}

	private checkPasswordRequired(
		foundConnectionToUpdate: ConnectionEntity,
		newConnectionParameters: UpdateConnectionDs['connection_parameters'],
	): void {
		if (this.isPasswordUpdateRequired(newConnectionParameters, foundConnectionToUpdate)) {
			throw new HttpException(
				{
					message: Messages.PASSWORD_MISSING,
				},
				HttpStatus.BAD_REQUEST,
			);
		}
	}

	private isPasswordUpdateRequired(
		newConnectionParameters: UpdateConnectionDs['connection_parameters'],
		foundConnectionToUpdate: ConnectionEntity,
	): boolean {
		const isTypeAgent = isConnectionTypeAgent(newConnectionParameters.type);
		const isPasswordMissing = !newConnectionParameters.password;
		// The stored password stays with the stored target. A new SSH server is a new target (GHSA-p6hp-q8fv-892f).
		const isTargetChanged = isConnectionTargetChanged(newConnectionParameters, foundConnectionToUpdate);

		return Boolean(newConnectionParameters.type) && !isTypeAgent && isPasswordMissing && isTargetChanged;
	}

	// The stored SSH key gives access to the hosts behind the SSH server. A new target needs the key again.
	private checkSshKeyRequired(
		foundConnectionToUpdate: ConnectionEntity,
		newConnectionParameters: UpdateConnectionDs['connection_parameters'],
	): void {
		if (
			newConnectionParameters.ssh &&
			!newConnectionParameters.privateSSHKey &&
			!isConnectionTypeAgent(newConnectionParameters.type) &&
			isConnectionTargetChanged(newConnectionParameters, foundConnectionToUpdate)
		) {
			throw new HttpException(
				{
					message: Messages.SSH_PASSWORD_MISSING,
				},
				HttpStatus.BAD_REQUEST,
			);
		}
	}

	private async renewOrCreateConnectionToken(connectionId: string): Promise<string> {
		return await this._dbContext.agentRepository.renewOrCreateConnectionToken(connectionId);
	}

	private clearNonRequiredConnectionAgentProperties(connection: ConnectionEntity): ConnectionEntity {
		delete connection.masterEncryption;
		delete connection.authSource;
		delete connection.schema;
		delete connection.sid;
		delete connection.ssh;
		delete connection.privateSSHKey;
		delete connection.sshHost;
		delete connection.sshPort;
		delete connection.sshUsername;
		delete connection.cert;
		delete connection.azure_encryption;
		delete connection.host;
		delete connection.port;
		delete connection.username;
		delete connection.password;
		delete connection.database;
		return connection;
	}
}
