// The table pages report every event to PostHog.
import posthog from 'posthog-js';

export function trackTableEvent(action: string, properties?: Record<string, unknown>): void {
	posthog.capture(action, properties);
}
