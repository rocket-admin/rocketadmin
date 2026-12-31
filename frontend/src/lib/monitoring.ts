// Error tracking and analytics, ported from frontend/src/main.ts, app.component.ts and
// posthog.service.ts:
// - Sentry: SaaS builds only.
// - PostHog: SaaS production builds only.

import type { Event } from '@sentry/vue';
import * as Sentry from '@sentry/vue';
import posthog from 'posthog-js';
import type { App } from 'vue';
import type { Router } from 'vue-router';
import { environment } from '@/environment';
import { hasToken, redactPosthogEvent, redactTokens } from './analytics-redaction';

const SENTRY_DSN = 'https://4d774c4c2c8a8f733cb4d43599cc0dc6@o4506084700389376.ingest.sentry.io/4506084702486528';
const POSTHOG_KEY = 'phc_VPnWHIMj9UjhRLPr7shATjgL0J4KrWWOHkK3JwZbnkw';

export function initMonitoring(app: App, router: Router): void {
	if (environment.saas) {
		Sentry.init({
			app,
			dsn: SENTRY_DSN,
			// Named by route template, like the Angular app, rather than by Vue route name.
			integrations: [Sentry.browserTracingIntegration({ router, routeLabel: 'path' })],
			tracePropagationTargets: ['localhost', /^https:\/\/rocket\.sitenova\.com\/api/],
			tracesSampleRate: 1.0,
			replaysSessionSampleRate: 0.1,
			replaysOnErrorSampleRate: 1.0,
			beforeSend: toAngularSentryEvent,
			beforeSendTransaction: toAngularSentryEvent,
		});
	}

	if (environment.saas && environment.production) {
		startPosthogOutsideTokenPages(router);
	}
}

/**
 * PostHog stores the URL of the first page and also sends it outside `before_send`, in the feature flag
 * request. So on a page with a token in the URL, PostHog starts only after the visitor goes to another
 * page. The hooks cover a later return to such a page, and the API calls that the recorder reads back.
 */
export function startPosthogOutsideTokenPages(router: Router): void {
	const start = () => {
		posthog.init(POSTHOG_KEY, {
			api_host: 'https://us.i.posthog.com',
			defaults: '2025-11-30',
			before_send: redactPosthogEvent,
			session_recording: {
				maskCapturedNetworkRequestFn: (request) => ({ ...request, name: request.name && redactTokens(request.name) }),
			},
		});
	};
	if (!hasToken(location.pathname)) {
		start();
		return;
	}
	const stopWaiting = router.afterEach((to) => {
		if (hasToken(to.path)) return;
		stopWaiting();
		start();
	});
}

/**
 * The route template as the Angular app names it: `/dashboard/:connectionId/:tableName` becomes
 * `/dashboard/:connection-id/:table-name`, and the catch-all becomes `**`. Keeps Sentry grouping,
 * alerts and dashboards the same across the cutover.
 */
export function toAngularRoutePath(path: string): string {
	if (path.startsWith('/:pathMatch')) return '**';
	return path.replace(/:([a-zA-Z]+)/g, (_match, name: string) => `:${kebabCase(name)}`);
}

/**
 * Renames the transaction and the route-param attributes the Vue router integration sets. It also drops
 * its `query.*` attributes: they carry filters, searches and primary-key values that Angular never sent.
 */
export function toAngularSentryEvent<T extends Event>(event: T): T {
	if (event.transaction) event.transaction = toAngularRoutePath(event.transaction);
	const data = event.contexts?.trace?.data;
	if (data) {
		for (const key of Object.keys(data)) {
			const value = data[key];
			delete data[key];
			if (key.startsWith('query.')) continue;
			const param = /^(?<base>url\.path\.parameter|url\.path\.params|params)\.(?<name>.+)$/.exec(key)?.groups;
			if (param) data[`${param.base}.${kebabCase(param.name ?? '')}`] = value;
			else if (key === 'url.template' && typeof value === 'string') data[key] = toAngularRoutePath(value);
			else data[key] = value;
		}
	}
	return event;
}

function kebabCase(name: string): string {
	return name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}
