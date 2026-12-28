import {
	BadRequestException,
	Body,
	Controller,
	Get,
	Inject,
	Post,
	Put,
	Query,
	UseGuards,
	UseInterceptors,
} from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { isRedisConnectionUrl } from '@rocketadmin/shared-code/dist/src/data-access-layer/shared/create-data-access-object.js';
import { TestConnectionResultDS } from '@rocketadmin/shared-code/dist/src/data-access-layer/shared/data-structures/test-result-connection.ds.js';
import { IGlobalDatabaseContext } from '../../common/application/global-database-context.interface.js';
import { BaseType, UseCaseType } from '../../common/data-injection.tokens.js';
import { BodyUuid } from '../../decorators/body-uuid.decorator.js';
import { GCLlId } from '../../decorators/gclid-decorator.js';
import { MasterPassword } from '../../decorators/master-password.decorator.js';
import { QueryUuid } from '../../decorators/query-uuid.decorator.js';
import { SlugUuid } from '../../decorators/slug-uuid.decorator.js';
import { Timeout } from '../../decorators/timeout.decorator.js';
import { UserId } from '../../decorators/user-id.decorator.js';
import { AmplitudeEventTypeEnum } from '../../enums/amplitude-event-type.enum.js';
import { InTransactionEnum } from '../../enums/in-transaction.enum.js';
import { Messages } from '../../exceptions/text/messages.js';
import { processExceptionMessage } from '../../exceptions/utils/process-exception-message.js';
import { ConnectionDiagramGuard } from '../../guards/connection-diagram.guard.js';
import { ConnectionEditGuard } from '../../guards/connection-edit.guard.js';
import { ConnectionReadGuard } from '../../guards/connection-read.guard.js';
import { isConnectionTypeAgent } from '../../helpers/is-connection-entity-agent.js';
import { slackPostMessage } from '../../helpers/slack/slack-post-message.js';
import { toPrettyErrorsMsg } from '../../helpers/to-pretty-errors-msg.js';
import { ValidationHelper } from '../../helpers/validators/validation-helper.js';
import { SentryInterceptor } from '../../interceptors/sentry.interceptor.js';
import { SuccessResponse } from '../../microservices/saas-microservice/data-structures/common-responce.ds.js';
import { AmplitudeService } from '../amplitude/amplitude.service.js';
import { FoundGroupResponseDto } from '../group/dto/found-group-response.dto.js';
import { FindUserDs } from '../user/application/data-structures/find-user.ds.js';
import { FoundUserDto } from '../user/dto/found-user.dto.js';
import { CreateConnectionDs } from './application/data-structures/create-connection.ds.js';
import { CreateGroupInConnectionDs } from './application/data-structures/create-group-in-connection.ds.js';
import { DeleteConnectionDs } from './application/data-structures/delete-connection.ds.js';
import { DeleteGroupInConnectionDs } from './application/data-structures/delete-group-in-connection.ds.js';
import { FindOneConnectionDs } from './application/data-structures/find-one-connection.ds.js';
import { FoundConnectionsDs } from './application/data-structures/found-connections.ds.js';
import { FoundOneConnectionDs } from './application/data-structures/found-one-connection.ds.js';
import { FoundPermissionsInConnectionDs } from './application/data-structures/found-permissions-in-connection.ds.js';
import { GetConnectionDiagramDs } from './application/data-structures/get-connection-diagram.ds.js';
import { GetGroupsInConnectionDs } from './application/data-structures/get-groups-in-connection.ds.js';
import { GetPermissionsInConnectionDs } from './application/data-structures/get-permissions-in-connection.ds.js';
import { PreviewConnectionDiagramDs } from './application/data-structures/preview-connection-diagram.ds.js';
import { RestoredConnectionDs } from './application/data-structures/restored-connection.ds.js';
import { UpdateConnectionDs } from './application/data-structures/update-connection.ds.js';
import { UpdateConnectionTitleDs } from './application/data-structures/update-connection-title.ds.js';
import { UpdateMasterPasswordDs } from './application/data-structures/update-master-password.ds.js';
import { ValidateConnectionMasterPasswordDs } from './application/data-structures/validate-connection-master-password.ds.js';
import { ConnectionDiagramPreviewRequestDTO } from './application/dto/connection-diagram-preview-request.dto.js';
import { ConnectionDiagramPreviewResponseDTO } from './application/dto/connection-diagram-preview-response.dto.js';
import { ConnectionDiagramResponseDTO } from './application/dto/connection-diagram-response.dto.js';
import { CreateConnectionDto } from './application/dto/create-connection.dto.js';
import { CreateGroupInConnectionDTO } from './application/dto/create-group-in-connection.dto.js';
import { CreatedConnectionDTO } from './application/dto/created-connection.dto.js';
import { DeleteConnectionReasonDto } from './application/dto/delete-connection.dto.js';
import { DeleteGroupFromConnectionDTO } from './application/dto/delete-group-from-connection-request.dto.js';
import { FoundUserGroupsInConnectionDTO } from './application/dto/found-user-groups-in-connection.dto.js';
import { ConnectionTokenResponseDTO } from './application/dto/new-connection-token-response.dto.js';
import { TestConnectionResponseDTO } from './application/dto/test-connection-response.dto.js';
import { UpdateConnectionTitleDto } from './application/dto/update-connection-title.dto.js';
import { UpdateMasterPasswordRequestBodyDto } from './application/dto/update-master-password-request-body.dto.js';
import { UpdatedConnectionResponseDTO } from './application/dto/updated-connection-response.dto.js';
import { ValidationResultRo } from './application/dto/validation-result.ro.js';
import {
	ICreateConnection,
	ICreateGroupInConnection,
	IDeleteConnection,
	IDeleteGroupInConnection,
	IFindConnections,
	IFindOneConnection,
	IFindUsersInConnection,
	IGetConnectionDiagram,
	IGetPermissionsForGroupInConnection,
	IGetUserGroupsInConnection,
	IPreviewConnectionDiagram,
	IRefreshConnectionAgentToken,
	IRestoreConnection,
	ITestConnection,
	IUnfreezeConnection,
	IUpdateConnection,
	IUpdateConnectionTitle,
	IUpdateMasterPassword,
	IValidateConnectionMasterPassword,
	IValidateConnectionToken,
} from './use-cases/use-cases.interfaces.js';
import { TokenValidationResult } from './use-cases/validate-connection-token.use.case.js';
import { isTestConnectionUtil } from './utils/is-test-connection-util.js';
import { validateCreateConnectionData } from './utils/validate-create-connection-data.js';

@UseInterceptors(SentryInterceptor)
@Timeout()
@Controller()
@ApiBearerAuth()
@ApiTags('Connection')
export class ConnectionController {
	constructor(
		@Inject(UseCaseType.FIND_CONNECTIONS)
		private readonly findConnectionsUseCase: IFindConnections,
		@Inject(UseCaseType.FIND_CONNECTION)
		private readonly findOneConnectionUseCase: IFindOneConnection,
		@Inject(UseCaseType.FIND_USERS_IN_CONNECTION)
		private readonly findAllUsersInConnectionUseCase: IFindUsersInConnection,
		@Inject(UseCaseType.CREATE_CONNECTION)
		private readonly createConnectionUseCase: ICreateConnection,
		@Inject(UseCaseType.UPDATE_CONNECTION)
		private readonly updateConnectionUseCase: IUpdateConnection,
		@Inject(UseCaseType.DELETE_CONNECTION)
		private readonly deleteConnectionUseCase: IDeleteConnection,
		@Inject(UseCaseType.DELETE_GROUP_FROM_CONNECTION)
		private readonly deleteGroupInConnectionUseCase: IDeleteGroupInConnection,
		@Inject(UseCaseType.CREATE_GROUP_IN_CONNECTION)
		private readonly createGroupInConnectionUseCase: ICreateGroupInConnection,
		@Inject(UseCaseType.GET_USER_GROUPS_IN_CONNECTION)
		private readonly getUserGroupsInConnectionUseCase: IGetUserGroupsInConnection,
		@Inject(UseCaseType.GET_PERMISSIONS_FOR_GROUP_IN_CONNECTION)
		private readonly getPermissionsForGroupInConnectionUseCase: IGetPermissionsForGroupInConnection,
		@Inject(UseCaseType.GET_USER_PERMISSIONS_FOR_GROUP_IN_CONNECTION)
		private readonly getUserPermissionsForGroupInConnectionUseCase: IGetPermissionsForGroupInConnection,
		@Inject(UseCaseType.TEST_CONNECTION_USE_CASE)
		private readonly testConnectionUseCase: ITestConnection,
		@Inject(UseCaseType.UPDATE_CONNECTION_MASTER_PASSWORD)
		private readonly updateConnectionMasterPasswordUseCase: IUpdateMasterPassword,
		@Inject(UseCaseType.RESTORE_CONNECTION)
		private readonly restoreConnectionUseCase: IRestoreConnection,
		@Inject(UseCaseType.VALIDATE_CONNECTION_TOKEN)
		private readonly validateConnectionTokenUseCase: IValidateConnectionToken,
		@Inject(UseCaseType.REFRESH_CONNECTION_AGENT_TOKEN)
		private readonly refreshConnectionAgentTokenUseCase: IRefreshConnectionAgentToken,
		@Inject(UseCaseType.VALIDATE_CONNECTION_MASTER_PASSWORD)
		private readonly validateConnectionMasterPasswordUseCase: IValidateConnectionMasterPassword,
		@Inject(UseCaseType.UNFREEZE_CONNECTION)
		private readonly unfreezeConnectionUseCase: IUnfreezeConnection,
		@Inject(UseCaseType.UPDATE_CONNECTION_TITLE)
		private readonly updateConnectionTitleUseCase: IUpdateConnectionTitle,
		@Inject(UseCaseType.GET_CONNECTION_DIAGRAM)
		private readonly getConnectionDiagramUseCase: IGetConnectionDiagram,
		@Inject(UseCaseType.PREVIEW_CONNECTION_DIAGRAM)
		private readonly previewConnectionDiagramUseCase: IPreviewConnectionDiagram,
		@Inject(BaseType.GLOBAL_DB_CONTEXT)
		protected _dbContext: IGlobalDatabaseContext,
		private readonly amplitudeService: AmplitudeService,
	) {}

	@ApiOperation({ summary: 'Get all connections where user have access' })
	@ApiResponse({
		status: 200,
		type: FoundConnectionsDs,
	})
	@Get('/connections')
	async findAll(@UserId() userId: string, @GCLlId() glidCookieValue: string): Promise<FoundConnectionsDs> {
		const userData: FindUserDs = {
			id: userId,
			gclidValue: glidCookieValue,
		};
		return await this.findConnectionsUseCase.execute(userData, InTransactionEnum.OFF);
	}

	@ApiOperation({ summary: 'Get all users in connection' })
	@ApiResponse({
		status: 200,
		type: Array<FoundUserDto>,
	})
	@UseGuards(ConnectionReadGuard)
	@Get('/connection/users/:connectionId')
	async findAllUsers(
		@UserId() userId: string,
		@SlugUuid('connectionId') connectionId: string,
	): Promise<Array<FoundUserDto>> {
		try {
			return await this.findAllUsersInConnectionUseCase.execute(connectionId, InTransactionEnum.OFF);
		} finally {
			const isConnectionTest = await this._dbContext.connectionRepository.isTestConnectionById(connectionId);
			await this.amplitudeService.formAndSendLogRecord(
				isConnectionTest
					? AmplitudeEventTypeEnum.connectionUsersReceivedTest
					: AmplitudeEventTypeEnum.connectionUsersReceived,
				userId,
			);
		}
	}

	@ApiOperation({ summary: 'Check connection master password' })
	@ApiResponse({
		status: 200,
		type: ValidationResultRo,
		description: 'Connection master password is valid.',
	})
	@Get('/connection/masterpwd/verify/:connectionId')
	async verifyConnectionMasterPwd(
		@SlugUuid('connectionId') connectionId: string,
		@MasterPassword() masterPwd: string,
		@UserId() userId: string,
	): Promise<ValidationResultRo> {
		if (!connectionId) {
			throw new BadRequestException(Messages.CONNECTION_ID_MISSING);
		}
		if (!masterPwd) {
			throw new BadRequestException(Messages.MASTER_PASSWORD_REQUIRED);
		}
		const inputData: ValidateConnectionMasterPasswordDs = {
			connectionId: connectionId,
			masterPassword: masterPwd,
			userId: userId,
		};
		return await this.validateConnectionMasterPasswordUseCase.execute(inputData, InTransactionEnum.OFF);
	}

	@ApiOperation({ summary: 'Find one connection by id' })
	@ApiResponse({
		status: 200,
		type: FoundOneConnectionDs,
	})
	@Get('/connection/one/:connectionId')
	async findOne(
		@SlugUuid('connectionId') connectionId: string,
		@MasterPassword() masterPwd: string,
		@UserId() userId: string,
	): Promise<FoundOneConnectionDs> {
		let foundConnection: FoundOneConnectionDs | null = null;
		try {
			const findOneConnectionInput: FindOneConnectionDs = {
				connectionId: connectionId,
				masterPwd: masterPwd,
				cognitoUserName: userId,
			};
			foundConnection = await this.findOneConnectionUseCase.execute(findOneConnectionInput, InTransactionEnum.OFF);
			return foundConnection;
		} finally {
			if (foundConnection?.connection) {
				const isTest = await this._dbContext.connectionRepository.isTestConnectionById(connectionId);
				await this.amplitudeService.formAndSendLogRecord(
					isTest ? AmplitudeEventTypeEnum.connectionReceivedTest : AmplitudeEventTypeEnum.connectionReceived,
					userId,
				);
			}
		}
	}

	@ApiOperation({ summary: 'Create new connection' })
	@ApiBody({ type: CreateConnectionDto })
	@ApiResponse({
		status: 201,
		description: 'Connection was created.',
		type: CreatedConnectionDTO,
	})
	@Post('/connection')
	async create(
		@Body() createConnectionDto: CreateConnectionDto,
		@UserId() userId: string,
		@MasterPassword() masterPwd: string,
	): Promise<CreatedConnectionDTO> {
		if (
			!createConnectionDto.password &&
			!isConnectionTypeAgent(createConnectionDto.type) &&
			!isRedisConnectionUrl(createConnectionDto.host)
		) {
			throw new BadRequestException(Messages.PASSWORD_MISSING);
		}
		if (createConnectionDto.masterEncryption && !masterPwd) {
			throw new BadRequestException(Messages.MASTER_PASSWORD_REQUIRED);
		}
		if (createConnectionDto.ssh && !createConnectionDto.privateSSHKey) {
			throw new BadRequestException(Messages.SSH_PASSWORD_MISSING);
		}
		const createConnectionDs: CreateConnectionDs = {
			connection_parameters: {
				azure_encryption: createConnectionDto.azure_encryption,
				cert: createConnectionDto.cert,
				database: createConnectionDto.database,
				host: createConnectionDto.host,
				masterEncryption: createConnectionDto.masterEncryption,
				password: createConnectionDto.password,
				port: createConnectionDto.port,
				privateSSHKey: createConnectionDto.privateSSHKey,
				schema: createConnectionDto.schema,
				sid: createConnectionDto.sid,
				ssh: createConnectionDto.ssh,
				sshHost: createConnectionDto.sshHost,
				sshPort: createConnectionDto.sshPort,
				sshUsername: createConnectionDto.sshUsername,
				ssl: createConnectionDto.ssl,
				title: createConnectionDto.title,
				type: createConnectionDto.type,
				username: createConnectionDto.username,
				authSource: createConnectionDto.authSource,
				dataCenter: createConnectionDto.dataCenter,
			},
			creation_info: {
				authorId: userId,
				masterPwd: masterPwd,
			},
		};
		return await this.createConnectionUseCase.execute(createConnectionDs, InTransactionEnum.ON);
	}

	@ApiOperation({ summary: 'Update connection' })
	@ApiBody({ type: CreateConnectionDto })
	@ApiResponse({
		status: 200,
		description: 'Connection was updated.',
		type: UpdatedConnectionResponseDTO,
	})
	@UseGuards(ConnectionEditGuard)
	@Put('/connection/:connectionId')
	async update(
		@Body() updateConnectionDto: CreateConnectionDto,
		@SlugUuid('connectionId') connectionId: string,
		@UserId() userId: string,
		@MasterPassword() masterPwd: string,
	): Promise<UpdatedConnectionResponseDTO> {
		const errors: string[] = [];
		if (updateConnectionDto.masterEncryption && !masterPwd) {
			errors.push(Messages.MASTER_PASSWORD_REQUIRED);
		}
		if (errors.length > 0) {
			throw new BadRequestException(toPrettyErrorsMsg(errors));
		}
		const connectionData: UpdateConnectionDs = {
			connection_parameters: {
				azure_encryption: updateConnectionDto.azure_encryption,
				cert: updateConnectionDto.cert,
				database: updateConnectionDto.database,
				host: updateConnectionDto.host,
				masterEncryption: updateConnectionDto.masterEncryption,
				password: updateConnectionDto.password,
				port: updateConnectionDto.port,
				privateSSHKey: updateConnectionDto.privateSSHKey,
				schema: updateConnectionDto.schema,
				sid: updateConnectionDto.sid,
				ssh: updateConnectionDto.ssh,
				sshHost: updateConnectionDto.sshHost,
				sshPort: updateConnectionDto.sshPort,
				sshUsername: updateConnectionDto.sshUsername,
				ssl: updateConnectionDto.ssl,
				title: updateConnectionDto.title,
				type: updateConnectionDto.type,
				username: updateConnectionDto.username,
				authSource: updateConnectionDto.authSource,
				dataCenter: updateConnectionDto.dataCenter,
			},
			update_info: {
				authorId: userId,
				connectionId: connectionId,
				masterPwd: masterPwd,
			},
		};

		const updatedConnection = await this.updateConnectionUseCase.execute(connectionData, InTransactionEnum.ON);
		return { connection: updatedConnection };
	}

	@ApiOperation({ summary: 'Delete connection' })
	@ApiBody({ type: DeleteConnectionReasonDto })
	@ApiResponse({
		status: 200,
		description: 'Connection was deleted.',
		type: CreatedConnectionDTO,
	})
	@UseGuards(ConnectionEditGuard)
	@Put('/connection/delete/:connectionId')
	async delete(
		@Body() reasonData: DeleteConnectionReasonDto,
		@UserId() userId: string,
		@SlugUuid('connectionId') connectionId: string,
		@MasterPassword() masterPwd: string,
	): Promise<CreatedConnectionDTO> {
		const inputData: DeleteConnectionDs = {
			connectionId: connectionId,
			cognitoUserName: userId,
			masterPwd: masterPwd,
		};
		const deleteResult = await this.deleteConnectionUseCase.execute(inputData, InTransactionEnum.ON);
		const isTest = isTestConnectionUtil(deleteResult);
		if (!isTest) {
			const userEmail = await this._dbContext.userRepository.getUserEmailOrReturnNull(userId);
			const slackMessage = Messages.USER_DELETED_CONNECTION(
				userEmail ?? '',
				reasonData.reason ?? '',
				reasonData.message ?? '',
			);
			await slackPostMessage(slackMessage);
		}
		await this.amplitudeService.formAndSendLogRecord(
			isTest ? AmplitudeEventTypeEnum.connectionDeletedTest : AmplitudeEventTypeEnum.connectionDeleted,
			inputData.cognitoUserName,
			{
				reason: reasonData.reason,
				message: reasonData.message,
			},
		);
		return deleteResult;
	}

	@ApiOperation({ summary: 'Delete group from connection' })
	@ApiBody({ type: DeleteGroupFromConnectionDTO })
	@ApiResponse({
		status: 200,
		description: 'Group was removed from connection.',
		type: FoundGroupResponseDto,
	})
	@UseGuards(ConnectionEditGuard)
	@Put('/connection/group/delete/:connectionId')
	async deleteGroupFromConnection(
		@BodyUuid('groupId') groupId: string,
		@SlugUuid('connectionId') connectionId: string,
		@UserId() userId: string,
	): Promise<FoundGroupResponseDto> {
		if (!groupId) {
			throw new BadRequestException(Messages.GROUP_ID_MISSING);
		}
		const inputData: DeleteGroupInConnectionDs = {
			groupId: groupId,
			connectionId: connectionId,
			cognitoUserName: userId,
		};
		return await this.deleteGroupInConnectionUseCase.execute(inputData, InTransactionEnum.ON);
	}

	@ApiOperation({ summary: 'Create new group in connection' })
	@ApiBody({ type: CreateGroupInConnectionDTO })
	@ApiResponse({
		status: 201,
		description: 'Group was created.',
		type: FoundGroupResponseDto,
	})
	@UseGuards(ConnectionEditGuard)
	@Post('/connection/group/:connectionId')
	async createGroupInConnection(
		@Body() groupData: CreateGroupInConnectionDTO,
		@SlugUuid('connectionId') connectionId: string,
		@UserId() userId: string,
	): Promise<FoundGroupResponseDto> {
		const { title } = groupData;
		if (!title) {
			throw new BadRequestException(Messages.GROUP_TITLE_MISSING);
		}
		const inputData: CreateGroupInConnectionDs = {
			group_parameters: {
				title: title,
				connectionId: connectionId,
			},
			creation_info: {
				cognitoUserName: userId,
			},
		};
		return await this.createGroupInConnectionUseCase.execute(inputData, InTransactionEnum.OFF);
	}

	@ApiOperation({ summary: 'Find all groups in connection' })
	@ApiResponse({
		status: 200,
		type: FoundUserGroupsInConnectionDTO,
		isArray: true,
	})
	@Get('/connection/groups/:connectionId')
	async getGroupsInConnection(
		@UserId() userId: string,
		@SlugUuid('connectionId') connectionId: string,
	): Promise<Array<FoundUserGroupsInConnectionDTO>> {
		if (!connectionId) {
			throw new BadRequestException(Messages.ID_MISSING);
		}
		const inputData: GetGroupsInConnectionDs = {
			connectionId: connectionId,
			cognitoUserName: userId,
		};
		return await this.getUserGroupsInConnectionUseCase.execute(inputData, InTransactionEnum.OFF);
	}

	@ApiOperation({ summary: 'Get group permissions for connection' })
	@ApiResponse({
		status: 200,
		type: FoundPermissionsInConnectionDs,
	})
	@Get('/connection/permissions')
	async getPermissionsForGroupInConnection(
		@QueryUuid('connectionId') connectionId: string,
		@QueryUuid('groupId') groupId: string,
		@UserId() userId: string,
		@MasterPassword() masterPwd: string,
	): Promise<FoundPermissionsInConnectionDs> {
		if (!connectionId || !groupId) {
			throw new BadRequestException(Messages.PARAMETER_MISSING);
		}
		const inputData: GetPermissionsInConnectionDs = {
			groupId: groupId,
			connectionId: connectionId,
			masterPwd: masterPwd,
			cognitoUserName: userId,
		};
		return await this.getPermissionsForGroupInConnectionUseCase.execute(inputData, InTransactionEnum.OFF);
	}

	@ApiOperation({ summary: 'Get user permissions for group and connection' })
	@ApiResponse({
		status: 200,
		type: FoundPermissionsInConnectionDs,
	})
	@Get('/connection/user/permissions')
	async getUserPermissionsForGroupInConnection(
		@QueryUuid('connectionId') connectionId: string,
		@QueryUuid('groupId') groupId: string,
		@UserId() userId: string,
		@MasterPassword() masterPwd: string,
	): Promise<FoundPermissionsInConnectionDs> {
		if (!connectionId || !groupId) {
			throw new BadRequestException(Messages.PARAMETER_MISSING);
		}
		const inputData: GetPermissionsInConnectionDs = {
			groupId: groupId,
			connectionId: connectionId,
			masterPwd: masterPwd,
			cognitoUserName: userId,
		};
		return await this.getUserPermissionsForGroupInConnectionUseCase.execute(inputData, InTransactionEnum.OFF);
	}
	@ApiOperation({ summary: 'Test connection' })
	@ApiBody({ type: CreateConnectionDto })
	@ApiResponse({
		status: 201,
		type: TestConnectionResponseDTO,
	})
	@ApiResponse({
		status: 403,
		description: 'The user cannot edit the connection that `connectionId` names.',
	})
	@Post('/connection/test/')
	async testConnection(
		@Body() testConnectionData: CreateConnectionDto,
		@Query('connectionId') connectionId: unknown,
		@MasterPassword() masterPwd: string,
		@UserId() userId: string,
	): Promise<TestConnectionResultDS> {
		const storedConnectionId = this.parseOptionalConnectionId(connectionId);
		const inputData: UpdateConnectionDs = {
			connection_parameters: {
				azure_encryption: testConnectionData.azure_encryption,
				cert: testConnectionData.cert,
				database: testConnectionData.database,
				host: testConnectionData.host,
				masterEncryption: testConnectionData.masterEncryption,
				password: testConnectionData.password,
				port: testConnectionData.port,
				privateSSHKey: testConnectionData.privateSSHKey,
				schema: testConnectionData.schema,
				sid: testConnectionData.sid,
				ssh: testConnectionData.ssh,
				sshHost: testConnectionData.sshHost,
				sshPort: testConnectionData.sshPort,
				sshUsername: testConnectionData.sshUsername,
				ssl: testConnectionData.ssl,
				title: testConnectionData.title,
				type: testConnectionData.type,
				username: testConnectionData.username,
				authSource: testConnectionData.authSource,
				dataCenter: testConnectionData.dataCenter,
			},
			update_info: {
				authorId: userId,
				connectionId: storedConnectionId ?? '',
				masterPwd: masterPwd,
			},
		};
		try {
			await validateCreateConnectionData(inputData);
		} catch (e: unknown) {
			const err = e as { response?: { message?: string }; message?: string };
			return {
				result: false,
				message: err?.response?.message || err?.message || Messages.CONNECTION_TYPE_INVALID,
			};
		}
		const result = await this.testConnectionUseCase.execute(inputData, InTransactionEnum.OFF);
		result.message = processExceptionMessage(result.message);
		return result;
	}

	@ApiOperation({ summary: 'Change connection master password' })
	@ApiBody({ type: UpdateMasterPasswordDs })
	@ApiResponse({
		status: 200,
		type: SuccessResponse,
		description: 'Connection master password was updated.',
	})
	@UseGuards(ConnectionEditGuard)
	@Put('/connection/encryption/update/:connectionId')
	async updateConnectionMasterPwd(
		@SlugUuid('connectionId') connectionId: string,
		@Body() passwordData: UpdateMasterPasswordRequestBodyDto,
	): Promise<SuccessResponse> {
		if (!connectionId) {
			throw new BadRequestException(Messages.CONNECTION_ID_MISSING);
		}
		const { oldMasterPwd, newMasterPwd } = passwordData;

		if (!oldMasterPwd) {
			throw new BadRequestException(Messages.MASTED_OLD_PASSWORD_MISSING);
		}
		if (!newMasterPwd) {
			throw new BadRequestException(Messages.MASTED_NEW_PASSWORD_MISSING);
		}
		const inputData: UpdateMasterPasswordDs = {
			connectionId: connectionId,
			newMasterPwd: newMasterPwd,
			oldMasterPwd: oldMasterPwd,
		};
		return await this.updateConnectionMasterPasswordUseCase.execute(inputData, InTransactionEnum.ON);
	}

	@ApiOperation({ summary: 'Restore connection encrypted with master password' })
	@ApiBody({ type: CreateConnectionDto })
	@ApiResponse({
		status: 201,
		description: 'Connection was created.',
		type: RestoredConnectionDs,
	})
	@UseGuards(ConnectionEditGuard)
	@Put('/connection/encryption/restore/:connectionId')
	async restore(
		@Body() restoreConnectionData: CreateConnectionDto,
		@SlugUuid('connectionId') connectionId: string,
		@UserId() userId: string,
		@MasterPassword() masterPwd: string,
	): Promise<RestoredConnectionDs> {
		const connectionData: UpdateConnectionDs = {
			connection_parameters: {
				title: restoreConnectionData.title,
				masterEncryption: restoreConnectionData.masterEncryption,
				type: restoreConnectionData.type,
				host: restoreConnectionData.host,
				port: restoreConnectionData.port,
				username: restoreConnectionData.username,
				password: restoreConnectionData.password,
				database: restoreConnectionData.database,
				schema: restoreConnectionData.schema,
				sid: restoreConnectionData.sid,
				ssh: restoreConnectionData.ssh,
				privateSSHKey: restoreConnectionData.privateSSHKey,
				sshHost: restoreConnectionData.sshHost,
				sshPort: restoreConnectionData.sshPort,
				sshUsername: restoreConnectionData.sshUsername,
				ssl: restoreConnectionData.ssl,
				cert: restoreConnectionData.cert,
				azure_encryption: restoreConnectionData.azure_encryption,
				authSource: restoreConnectionData.authSource,
				dataCenter: restoreConnectionData.dataCenter,
			},
			update_info: {
				connectionId: connectionId,
				masterPwd: masterPwd,
				authorId: userId,
			},
		};

		if (!connectionId) {
			throw new BadRequestException(Messages.ID_MISSING);
		}

		if (connectionData.connection_parameters.masterEncryption && !masterPwd) {
			throw new BadRequestException(Messages.MASTER_PASSWORD_REQUIRED);
		}

		await validateCreateConnectionData(connectionData);
		return await this.restoreConnectionUseCase.execute(connectionData, InTransactionEnum.ON);
	}

	@ApiOperation({ summary: 'Check connection agent token validity' })
	@ApiResponse({
		status: 200,
		description: 'Connection token is valid.',
		type: Boolean,
	})
	@ApiQuery({ name: 'token', required: true })
	@SkipThrottle()
	@Get('/connection/token/')
	async validateConnectionAgentToken(@Query('token') token: string): Promise<TokenValidationResult> {
		if (!token || typeof token !== 'string' || token.length === 0) {
			return { isValid: false };
		}
		return await this.validateConnectionTokenUseCase.execute(token, InTransactionEnum.OFF);
	}

	@ApiOperation({ summary: 'Generate new connection token' })
	@ApiResponse({
		status: 200,
		description: 'New connection token was generated.',
		type: ConnectionTokenResponseDTO,
	})
	@UseGuards(ConnectionEditGuard)
	@Get('/connection/token/refresh/:connectionId')
	async refreshConnectionAgentToken(@SlugUuid('connectionId') connectionId: string): Promise<{ token: string }> {
		if (!connectionId) {
			throw new BadRequestException(Messages.CONNECTION_ID_MISSING);
		}
		return await this.refreshConnectionAgentTokenUseCase.execute(connectionId, InTransactionEnum.ON);
	}

	@ApiOperation({ summary: 'Unfreeze connection' })
	@ApiResponse({
		status: 200,
		type: SuccessResponse,
		description: 'The connection was unfrozen.',
	})
	@UseGuards(ConnectionEditGuard)
	@Put('/connection/unfreeze/:connectionId')
	async unfreezeConnection(
		@UserId() userId: string,
		@SlugUuid('connectionId') connectionId: string,
	): Promise<SuccessResponse> {
		if (!connectionId) {
			throw new BadRequestException(Messages.CONNECTION_ID_MISSING);
		}
		return await this.unfreezeConnectionUseCase.execute({ connectionId, userId }, InTransactionEnum.ON);
	}

	@ApiOperation({ summary: 'Update connection title' })
	@ApiBody({ type: UpdateConnectionTitleDto })
	@ApiResponse({
		status: 200,
		type: SuccessResponse,
		description: 'Connection title was updated.',
	})
	@UseGuards(ConnectionEditGuard)
	@Put('/connection/title/:connectionId')
	async updateConnectionTitle(
		@Body() titleData: UpdateConnectionTitleDto,
		@SlugUuid('connectionId') connectionId: string,
		@UserId() userId: string,
	): Promise<SuccessResponse> {
		if (!connectionId) {
			throw new BadRequestException(Messages.CONNECTION_ID_MISSING);
		}
		const inputData: UpdateConnectionTitleDs = {
			connectionId,
			userId,
			title: titleData.title,
		};
		return await this.updateConnectionTitleUseCase.execute(inputData, InTransactionEnum.ON);
	}

	@ApiOperation({ summary: 'Get Mermaid diagram of connection database structure (SQL only)' })
	@ApiResponse({
		status: 200,
		type: ConnectionDiagramResponseDTO,
	})
	@UseGuards(ConnectionDiagramGuard)
	@Timeout(90000)
	@Get('/connection/diagram/:connectionId')
	async getConnectionDiagram(
		@SlugUuid('connectionId') connectionId: string,
		@MasterPassword() masterPwd: string,
		@UserId() userId: string,
	): Promise<ConnectionDiagramResponseDTO> {
		if (!connectionId) {
			throw new BadRequestException(Messages.CONNECTION_ID_MISSING);
		}
		const inputData: GetConnectionDiagramDs = {
			connectionId,
			masterPwd,
			userId,
		};
		return await this.getConnectionDiagramUseCase.execute(inputData, InTransactionEnum.OFF);
	}

	@ApiOperation({
		summary:
			'Preview Mermaid diagram with proposed DDL changes applied (SQL only). Nothing is executed against the real database — statements are parsed and applied to an in-memory copy of the schema.',
	})
	@ApiBody({ type: ConnectionDiagramPreviewRequestDTO })
	@ApiResponse({
		status: 200,
		type: ConnectionDiagramPreviewResponseDTO,
	})
	@UseGuards(ConnectionDiagramGuard)
	@Timeout(90000)
	@Post('/connection/diagram/:connectionId/preview')
	async previewConnectionDiagram(
		@SlugUuid('connectionId') connectionId: string,
		@MasterPassword() masterPwd: string,
		@UserId() userId: string,
		@Body() body: ConnectionDiagramPreviewRequestDTO,
	): Promise<ConnectionDiagramPreviewResponseDTO> {
		if (!connectionId) {
			throw new BadRequestException(Messages.CONNECTION_ID_MISSING);
		}
		const inputData: PreviewConnectionDiagramDs = {
			connectionId,
			masterPwd,
			userId,
			sqlCommands: body.sqlCommands,
		};
		return await this.previewConnectionDiagramUseCase.execute(inputData, InTransactionEnum.OFF);
	}

	// The query parser can give an array or an object. Only a valid id string can select a stored connection.
	private parseOptionalConnectionId(connectionId: unknown): string | undefined {
		if (connectionId === undefined || connectionId === '') {
			return undefined;
		}
		if (
			typeof connectionId === 'string' &&
			(ValidationHelper.isValidUUID(connectionId) || ValidationHelper.isValidNanoId(connectionId))
		) {
			return connectionId;
		}
		throw new BadRequestException(Messages.UUID_INVALID);
	}
}
