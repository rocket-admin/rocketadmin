import { NestApplicationOptions, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import * as Sentry from '@sentry/node';
import bodyParser from 'body-parser';
import { ValidationError } from 'class-validator';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';
import { ApplicationModule } from './app.module.js';
import { WinstonLogger } from './entities/logging/winston-logger.js';
import { AllExceptionsFilter } from './exceptions/all-exceptions.filter.js';
import { ValidationException } from './exceptions/custom-exceptions/validation-exception.js';
import { Constants } from './helpers/constants/constants.js';
import { publicCrudCorsMiddleware } from './middlewares/public-crud-cors.middleware.js';
import { appConfig } from './shared/config/app-config.js';
import { upgradePgliteDataDirIfNeeded } from './shared/database/pglite-upgrade.js';

async function bootstrap() {
	try {
		appConfig.validate();
		// The upgrade must finish before an engine opens the data directory. An error stops the process.
		const pgliteDataDir = appConfig.resolvePgliteDataDir();
		if (pgliteDataDir) {
			await upgradePgliteDataDirIfNeeded(pgliteDataDir);
		}
		// Before the app is built: Sentry's default integrations install the process-level
		// uncaughtException / unhandledRejection handlers. An init after NestFactory.create
		// left every module-init and DB-connect failure on the floor. A blank/unset DSN keeps every
		// capture call a no-op.
		Sentry.init({
			dsn: appConfig.thirdParty.sentryDsn ?? undefined,
			// Separates prod/staging/dev events; unset shows as Sentry's default.
			environment: process.env.SENTRY_ENVIRONMENT,
			// Was a hard-coded 1.0. 100% performance tracing in prod is a cost bug, and errors
			// are captured regardless of this rate. Same env knob + default as agents-core/saas.
			// NOTE: with the init here (after express/typeorm are loaded), a nonzero rate yields
			// few real traces. Real tracing needs a `node --import` preload init
			// (see plan 30's rolled-back addendum).
			tracesSampleRate: Number(process.env.SENTRY_TRACES_SAMPLE_RATE ?? 0) || 0,
			// @sentry/node v11 replaced `sendDefaultPii` with `dataCollection` and made the unset
			// default permissive (request/response bodies, cookies, DB query data, GenAI prompts).
			// This is the v10 baseline from the SDK migration guide: never ship customer DB rows,
			// credentials or AI prompts to Sentry.
			dataCollection: {
				userInfo: false,
				cookies: false,
				httpHeaders: {
					request: { deny: ['forwarded', '-ip', 'remote-', 'via', '-user'] },
					response: { deny: ['forwarded', '-ip', 'remote-', 'via', '-user'] },
				},
				httpBodies: [],
				urlQueryParams: { deny: ['forwarded', '-ip', 'remote-', 'via', '-user'] },
				genAI: { inputs: false, outputs: false },
				databaseQueryData: false,
				queues: false,
				graphQL: { document: false, variables: false },
			},
		});
		const appOptions: NestApplicationOptions = {
			rawBody: true,
			logger: new WinstonLogger(),
		};

		const app = await NestFactory.create<NestExpressApplication>(ApplicationModule, appOptions);
		app.useLogger(app.get(WinstonLogger));
		app.set('query parser', 'extended');

		const globalPrefix = appConfig.app.globalPrefix;
		app.setGlobalPrefix(globalPrefix);

		app.useGlobalFilters(new AllExceptionsFilter(app.get(WinstonLogger)));

		app.use(helmet());

		// Wildcard CORS for the public table CRUD routes. The app registers it before the global
		// enableCors(), so it owns these routes before the global allowlist runs. That includes the
		// OPTIONS preflight.
		app.use(publicCrudCorsMiddleware);

		app.enableCors({
			origin: [
				'https://app.autoadmin.org',
				'http://localhost:4200',
				'https://app.rocketadmin.org',
				'https://app-beta.rocketadmin.com',
				...Constants.PRIMARY_SAAS_DOMAINS.map((domain) => `https://${domain}`),
				Constants.APP_DOMAIN_ADDRESS,
			],
			methods: 'GET,PUT,PATCH,POST,DELETE',
			credentials: true,
			preflightContinue: false,
			optionsSuccessStatus: 204,
		});

		app.use(cookieParser());

		app.use(bodyParser.json({ limit: '10mb' }));
		app.use(bodyParser.urlencoded({ limit: '10mb', extended: true }));

		const config = new DocumentBuilder()
			.setTitle('Rocketadmin')
			.setDescription('The Rocketadmin API description')
			.setVersion('1.0')
			.addTag('rocketadmin')
			.setBasePath(globalPrefix)
			.addApiKey({
				type: 'apiKey',
				name: 'x-api-key',
				in: 'header',
			})
			.addCookieAuth(Constants.JWT_COOKIE_KEY_NAME)
			.build();
		const document = SwaggerModule.createDocument(app, config);
		SwaggerModule.setup('docs', app, document);

		app.useGlobalPipes(
			new ValidationPipe({
				exceptionFactory(validationErrors: ValidationError[] = []) {
					return new ValidationException(validationErrors);
				},
			}),
		);

		// The API listens only on the loopback interface. Clients must use nginx, which proxies `/api` to this port.
		await app.listen(3000, '127.0.0.1');
	} catch (e) {
		console.error(`Failed to initialize, due to ${e}`);
		process.exit(1);
	}
}

const temp = process.exit;

process.exit = () => {
	console.trace();
	process.exit = temp;
	process.exit();
};

bootstrap().catch((e) => {
	console.error(`Bootstrap promise failed with error: ${e}`);
	process.exit(1);
});
