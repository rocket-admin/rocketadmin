import { ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { getDataAccessObject } from '@rocketadmin/shared-code/dist/src/data-access-layer/shared/create-data-access-object.js';
import { ConnectionTypesEnum } from '@rocketadmin/shared-code/dist/src/shared/enums/connection-types-enum.js';
import AbstractUseCase from '../../../common/abstract-use.case.js';
import { IGlobalDatabaseContext } from '../../../common/application/global-database-context.interface.js';
import { BaseType } from '../../../common/data-injection.tokens.js';
import { Messages } from '../../../exceptions/text/messages.js';
import { processExceptionMessage } from '../../../exceptions/utils/process-exception-message.js';
import { Encryptor } from '../../../helpers/encryption/encryptor.js';
import { isConnectionTypeAgent } from '../../../helpers/is-connection-entity-agent.js';
import { slackPostMessage } from '../../../helpers/slack/slack-post-message.js';
import { CedarPermissionsService } from '../../cedar-authorization/cedar-permissions.service.js';
import { CreateConnectionDs } from '../application/data-structures/create-connection.ds.js';
import { TestConnectionResultDs } from '../application/data-structures/test-connection-result.ds.js';
import { UpdateConnectionDs } from '../application/data-structures/update-connection.ds.js';
import { decryptConnectionCredentialsAsync } from '../utils/decrypt-connection-credentials-async.js';
import { isHostAllowed } from '../utils/is-host-allowed.js';
import { isTestConnectionUtil } from '../utils/is-test-connection-util.js';
import { processAWSConnection } from '../utils/process-aws-connection.util.js';
import { decideStoredSecretsUse, isPasswordOptional } from '../utils/stored-secrets-target.util.js';
import { ITestConnection } from './use-cases.interfaces.js';

@Injectable()
export class TestConnectionUseCase
	extends AbstractUseCase<UpdateConnectionDs, TestConnectionResultDs>
	implements ITestConnection
{
	constructor(
		@Inject(BaseType.GLOBAL_DB_CONTEXT)
		protected _dbContext: IGlobalDatabaseContext,
		private readonly cedarPermissions: CedarPermissionsService,
	) {
		super();
	}

	protected async implementation(inputData: UpdateConnectionDs): Promise<TestConnectionResultDs> {
		const checkingResult = await isHostAllowed(inputData.connection_parameters);
		if (!checkingResult) {
			return {
				result: false,
				message: Messages.CANNOT_CREATE_CONNECTION_TO_THIS_HOST,
			};
		}

		let {
			// eslint-disable-next-line prefer-const
			update_info: { connectionId, masterPwd },
			connection_parameters: connectionData,
		} = inputData;

		if (connectionId) {
			// The stored secrets are in use from this point. Only a user who can edit the connection can test it.
			// An unknown id gets the same answer, so the route does not show which ids exist.
			const canEdit = await this.cedarPermissions.checkUserConnectionEdit(inputData.update_info.authorId, connectionId);
			if (!canEdit) {
				throw new ForbiddenException(Messages.DONT_HAVE_PERMISSIONS);
			}
			try {
				let toUpdate = await this._dbContext.connectionRepository.findOne({ where: { id: connectionId } });
				if (!toUpdate) {
					return {
						result: false,
						message: Messages.CONNECTION_NOT_FOUND,
					};
				}
				await decryptConnectionCredentialsAsync(toUpdate);
				if (toUpdate?.masterEncryption && !masterPwd) {
					return {
						result: false,
						message: Messages.MASTER_PASSWORD_MISSING,
					};
				}
				if (isConnectionTypeAgent(toUpdate.type)) {
					const qb = this._dbContext.connectionRepository
						.createQueryBuilder('connection')
						.leftJoinAndSelect('connection.agent', 'agent')
						.where('connection.id = :id', { id: connectionId });
					toUpdate = await qb.getOne();
				}

				if (!toUpdate) {
					return {
						result: false,
						message: Messages.CONNECTION_NOT_FOUND,
					};
				}

				['password', 'privateSSHKey', 'cert'].forEach((key) => {
					const data = connectionData as unknown as Record<string, unknown>;
					// eslint-disable-next-line security/detect-object-injection
					if (!data[key]) {
						// eslint-disable-next-line security/detect-object-injection
						delete data[key];
					}
				});

				if (toUpdate.masterEncryption && (!masterPwd || masterPwd.length <= 0)) {
					return {
						result: false,
						message: Messages.MASTER_PASSWORD_MISSING,
					};
				}

				if (toUpdate.masterEncryption) {
					toUpdate = Encryptor.decryptConnectionCredentials(toUpdate, masterPwd);
				}

				if (isTestConnectionUtil(toUpdate)) {
					// A demo connection holds secrets of the platform. The request cannot change its parameters.
					return await this.testConnection(
						getDataAccessObject(toUpdate),
						toUpdate as unknown as UpdateConnectionDs['connection_parameters'],
						inputData.update_info.authorId,
						toUpdate.type as ConnectionTypesEnum,
					);
				}

				const secretsDecision = decideStoredSecretsUse(connectionData, toUpdate);
				if (secretsDecision.error) {
					return {
						result: false,
						message: secretsDecision.error,
					};
				}
				if (!secretsDecision.keepStoredPassword) {
					toUpdate.password = null;
				}
				if (!secretsDecision.keepStoredSshKey) {
					toUpdate.privateSSHKey = null;
				}

				const updated = Object.assign(toUpdate, connectionData);
				const dataForProcessing: CreateConnectionDs = {
					connection_parameters: updated,
					creation_info: null as unknown as CreateConnectionDs['creation_info'],
				};
				const processed = (await processAWSConnection(dataForProcessing)).connection_parameters;
				Object.assign(updated, processed);
				const dao = getDataAccessObject(updated);

				return await this.testConnection(
					dao,
					updated,
					inputData.update_info.authorId,
					inputData.connection_parameters.type,
				);
			} catch (e: unknown) {
				return {
					result: false,
					message: `${Messages.CONNECTION_TEST_FAILED}${e instanceof Error ? e.message : String(e)}`,
				};
			}
		} else {
			if (!connectionData.password && !isPasswordOptional(connectionData.type, connectionData.host)) {
				return {
					result: false,
					message: Messages.PASSWORD_MISSING,
				};
			}

			const dataForProcessing: CreateConnectionDs = {
				connection_parameters: connectionData,
				creation_info: null as unknown as CreateConnectionDs['creation_info'],
			};
			connectionData = (await processAWSConnection(dataForProcessing)).connection_parameters;
			const dao = getDataAccessObject(connectionData);

			return await this.testConnection(
				dao,
				connectionData,
				inputData.update_info.authorId,
				inputData.connection_parameters.type,
			);
		}
	}

	private async testConnection(
		dao: { testConnect: () => Promise<TestConnectionResultDs> },
		connectionData: UpdateConnectionDs['connection_parameters'],
		authorId: string,
		connectionType: ConnectionTypesEnum,
	): Promise<TestConnectionResultDs> {
		let testResult: TestConnectionResultDs | undefined;
		try {
			testResult = await dao.testConnect();
			return testResult;
		} catch (e: unknown) {
			let text: string = (e instanceof Error ? e.message : String(e)).toLowerCase();

			if (text.includes('ssl required') || text.includes('ssl connection required')) {
				connectionData.ssl = true;
				const dao = getDataAccessObject(connectionData);
				try {
					testResult = await dao.testConnect();
					return testResult;
				} catch (e: unknown) {
					text = e instanceof Error ? e.message : String(e);
				}
			}

			text = processExceptionMessage(text);
			return {
				result: false,
				message: text,
			};
		} finally {
			if (testResult?.result) {
				const foundUser = await this._dbContext.userRepository.findOneUserById(authorId);
				await slackPostMessage(Messages.USER_SUCCESSFULLY_TESTED_CONNECTION(foundUser?.email ?? '', connectionType));
			}
		}
	}
}
