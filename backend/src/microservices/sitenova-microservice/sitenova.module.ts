import { MiddlewareConsumer, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { SaaSAuthMiddleware } from '../../authorization/saas-auth.middleware.js';
import { GlobalDatabaseContext } from '../../common/application/global-database-context.js';
import { BaseType, UseCaseType } from '../../common/data-injection.tokens.js';
import { AgentModule } from '../../entities/agent/agent.module.js';
import { CompanyInfoEntity } from '../../entities/company-info/company-info.entity.js';
import { ConnectionEntity } from '../../entities/connection/connection.entity.js';
import { ConnectionModule } from '../../entities/connection/connection.module.js';
import { ConnectionPropertiesEntity } from '../../entities/connection-properties/connection-properties.entity.js';
import { CustomFieldsEntity } from '../../entities/custom-field/custom-fields.entity.js';
import { GroupEntity } from '../../entities/group/group.entity.js';
import { LogOutEntity } from '../../entities/log-out/log-out.entity.js';
import { SecretAccessLogEntity } from '../../entities/secret-access-log/secret-access-log.entity.js';
import { TableLogsEntity } from '../../entities/table-logs/table-logs.entity.js';
import { TableSettingsEntity } from '../../entities/table-settings/common-table-settings/table-settings.entity.js';
import { UserEntity } from '../../entities/user/user.entity.js';
import { UserModule } from '../../entities/user/user.module.js';
import { UserSecretEntity } from '../../entities/user-secret/user-secret.entity.js';
import { TableWidgetEntity } from '../../entities/widget/table-widget.entity.js';
import { SitenovaEndUserAuthService } from './services/sitenova-enduser-auth.service.js';
import { SitenovaInternalController } from './sitenova-internal.controller.js';
import { SitenovaActivateRowEventActionsUseCase } from './use-cases/sitenova-activate-row-event-actions.use.case.js';
import { SitenovaExecuteRawQueryUseCase } from './use-cases/sitenova-execute-raw-query.use.case.js';
import { SitenovaGetConnectionUseCase } from './use-cases/sitenova-get-connection.use.case.js';
import { SitenovaValidatePublicReadUseCase } from './use-cases/sitenova-validate-public-read.use.case.js';

@Module({
	imports: [
		TypeOrmModule.forFeature([
			ConnectionEntity,
			CustomFieldsEntity,
			GroupEntity,
			TableLogsEntity,
			TableSettingsEntity,
			TableWidgetEntity,
			UserEntity,
			ConnectionPropertiesEntity,
			LogOutEntity,
			UserSecretEntity,
			CompanyInfoEntity,
			SecretAccessLogEntity,
		]),
		AgentModule,
		ConnectionModule,
		UserModule,
	],
	providers: [
		{
			provide: BaseType.GLOBAL_DB_CONTEXT,
			useClass: GlobalDatabaseContext,
		},
		SitenovaEndUserAuthService,
		{
			provide: UseCaseType.SITENOVA_EXECUTE_RAW_QUERY,
			useClass: SitenovaExecuteRawQueryUseCase,
		},
		{
			provide: UseCaseType.SITENOVA_GET_CONNECTION,
			useClass: SitenovaGetConnectionUseCase,
		},
		{
			provide: UseCaseType.SITENOVA_VALIDATE_PUBLIC_READ,
			useClass: SitenovaValidatePublicReadUseCase,
		},
		{
			provide: UseCaseType.SITENOVA_ACTIVATE_ROW_EVENT_ACTIONS,
			useClass: SitenovaActivateRowEventActionsUseCase,
		},
	],
	controllers: [SitenovaInternalController],
})
export class SitenovaModule {
	public configure(consumer: MiddlewareConsumer): void {
		consumer.apply(SaaSAuthMiddleware).forRoutes(SitenovaInternalController);
	}
}
