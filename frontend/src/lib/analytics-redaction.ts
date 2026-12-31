// The pages from the emailed links have a credential in the path. An example is
// `/company/<id>/verify/<token>`. A person with the token can use the link. Thus the token must not
// go to an analytics service. The API calls of these pages have the same shape.
import type { CaptureResult } from 'posthog-js';

const TOKEN_PATH = /(\/(?:user|company)\/(?:[\w-]+\/)*verify\/)(?!request(?:[/?#]|$))[^/?#\s"'<>&;,]+/g;

export function redactTokens(text: string): string {
	return text.replace(TOKEN_PATH, '$1[redacted]');
}

export function hasToken(path: string): boolean {
	return redactTokens(path) !== path;
}

/** Copies a value and redacts each string in it. Object keys are included: heatmap data uses URLs as keys. */
function redactDeep<T>(value: T): T {
	if (typeof value === 'string') return redactTokens(value) as T;
	if (Array.isArray(value)) return value.map(redactDeep) as T;
	if (value && Object.getPrototypeOf(value) === Object.prototype) {
		return Object.fromEntries(Object.entries(value).map(([key, entry]) => [redactTokens(key), redactDeep(entry)])) as T;
	}
	return value;
}

/** The PostHog `before_send` hook. */
export function redactPosthogEvent(event: CaptureResult | null): CaptureResult | null {
	// Recording data is large and can be compressed. `maskCapturedNetworkRequestFn` redacts its URLs.
	if (!event || event.event === '$snapshot') return event;
	return redactDeep(event);
}
