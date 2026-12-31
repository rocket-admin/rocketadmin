// The table browser reports every event to PostHog.
import posthog from 'posthog-js';

export function track(action: string, properties?: Record<string, unknown>): void {
	posthog.capture(action, properties);
}
