import type { CaptureResult } from 'posthog-js';
import { describe, expect, it } from 'vitest';
import { hasToken, redactPosthogEvent, redactTokens } from './analytics-redaction';

const ORIGIN = 'https://rocket.sitenova.com';

describe('redactTokens', () => {
	it.each([
		['/external/user/email/verify/SECRET', '/external/user/email/verify/[redacted]'],
		['/external/user/email/change/verify/SECRET', '/external/user/email/change/verify/[redacted]'],
		['/external/user/password/reset/verify/SECRET', '/external/user/password/reset/verify/[redacted]'],
		['/company/c-1/verify/SECRET?a=1#b', '/company/c-1/verify/[redacted]?a=1#b'],
		[`${ORIGIN}/api/company/invite/verify/SECRET`, `${ORIGIN}/api/company/invite/verify/[redacted]`],
		[`see ${ORIGIN}/company/c-1/verify/SECRET, then`, `see ${ORIGIN}/company/c-1/verify/[redacted], then`],
	])('redacts %s', (input, expected) => {
		expect(redactTokens(input)).toBe(expected);
		expect(hasToken(input)).toBe(true);
	});

	it.each(['/connections-list', '/dashboard/c-1/verify/entry', '/api/user/email/verify/request', '/company', ''])(
		'leaves %s alone',
		(input) => {
			expect(redactTokens(input)).toBe(input);
			expect(hasToken(input)).toBe(false);
		},
	);
});

describe('redactPosthogEvent', () => {
	it('redacts strings and keys at every level, and keeps the other values', () => {
		const url = `${ORIGIN}/company/c-1/verify/SECRET`;
		const timestamp = new Date(0);
		const event = {
			uuid: 'u',
			event: '$pageview',
			timestamp,
			properties: {
				$current_url: url,
				$pathname: '/company/c-1/verify/SECRET',
				$screen_height: 900,
				$elements: [{ attr__href: url }],
				$heatmap_data: { [url]: [{ x: 1 }] },
			},
			$set: { $current_url: url },
			$set_once: { $initial_current_url: url },
		} as unknown as CaptureResult;

		const result = redactPosthogEvent(event);

		expect(JSON.stringify(result)).not.toContain('SECRET');
		expect(result?.properties.$current_url).toBe(`${ORIGIN}/company/c-1/verify/[redacted]`);
		expect(result?.properties.$screen_height).toBe(900);
		expect(result?.timestamp).toBe(timestamp);
	});

	it('passes a dropped event through', () => {
		expect(redactPosthogEvent(null)).toBeNull();
	});
});
