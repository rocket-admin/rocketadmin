import type { Event } from '@sentry/vue';
import posthog from 'posthog-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createRouter, createWebHistory } from 'vue-router';
import { startPosthogOutsideTokenPages, toAngularRoutePath, toAngularSentryEvent } from './monitoring';

describe('startPosthogOutsideTokenPages', () => {
	const init = vi.spyOn(posthog, 'init');
	const urlsAtStart: string[] = [];
	const makeRouter = () =>
		createRouter({ history: createWebHistory(), routes: [{ path: '/:path(.*)*', component: {} }] });

	beforeEach(() => {
		urlsAtStart.length = 0;
		init.mockReset().mockImplementation(() => {
			urlsAtStart.push(location.pathname);
			return posthog;
		});
	});

	afterEach(() => history.replaceState(null, '', '/'));

	it('starts at once on a page without a token', () => {
		history.replaceState(null, '', '/login');
		startPosthogOutsideTokenPages(makeRouter());
		expect(urlsAtStart).toEqual(['/login']);
	});

	it('waits on a token page, then starts one time on the next page', async () => {
		history.replaceState(null, '', '/company/c-1/verify/SECRET');
		const router = makeRouter();
		startPosthogOutsideTokenPages(router);
		await router.push('/company/c-1/verify/SECRET');
		expect(init).not.toHaveBeenCalled();

		await router.push('/connections-list');
		await router.push('/company');
		expect(urlsAtStart).toEqual(['/connections-list']);
	});

	it('redacts the URLs in recordings', () => {
		startPosthogOutsideTokenPages(makeRouter());
		const mask = init.mock.calls[0]?.[1]?.session_recording?.maskCapturedNetworkRequestFn;
		const request = { name: 'https://rocket.sitenova.com/api/user/email/verify/SECRET' };
		expect(mask?.(request as never)?.name).toBe('https://rocket.sitenova.com/api/user/email/verify/[redacted]');
	});
});

describe('toAngularRoutePath', () => {
	it('uses the Angular param names', () => {
		expect(toAngularRoutePath('/dashboard/:connectionId/:tableName/entry')).toBe(
			'/dashboard/:connection-id/:table-name/entry',
		);
		expect(toAngularRoutePath('/company/:companyId/verify/:verificationToken')).toBe(
			'/company/:company-id/verify/:verification-token',
		);
		expect(toAngularRoutePath('/connections-list')).toBe('/connections-list');
	});

	it('names the 404 route like the Angular catch-all', () => {
		expect(toAngularRoutePath('/:pathMatch(.*)*')).toBe('**');
	});
});

describe('toAngularSentryEvent', () => {
	it('renames the transaction and param attributes, and drops query values', () => {
		const event: Event = {
			transaction: '/dashboard/:connectionId/:tableName',
			contexts: {
				trace: {
					trace_id: 't',
					span_id: 's',
					data: {
						'url.template': '/dashboard/:connectionId/:tableName',
						'url.path.parameter.connectionId': 'c1',
						'params.tableName': 'users',
						'query.filters': '(email:(eq:a@b.c))',
						'query.id': '7',
						'sentry.op': 'navigation',
					},
				},
			},
		};

		const result = toAngularSentryEvent(event);

		expect(result.transaction).toBe('/dashboard/:connection-id/:table-name');
		expect(result.contexts?.trace?.data).toEqual({
			'url.template': '/dashboard/:connection-id/:table-name',
			'url.path.parameter.connection-id': 'c1',
			'params.table-name': 'users',
			'sentry.op': 'navigation',
		});
	});

	it('leaves events without route data alone', () => {
		expect(toAngularSentryEvent({ message: 'boom' })).toEqual({ message: 'boom' });
	});
});
