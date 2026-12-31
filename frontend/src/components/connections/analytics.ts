// The connection pages report every event to PostHog.
import posthog from 'posthog-js';

export function trackConnectionEvent(action: string, properties?: Record<string, unknown>): void {
	posthog.capture(action, properties);
}
