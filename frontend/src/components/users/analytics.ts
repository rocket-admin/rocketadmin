// The users-access dialogs report their successes to PostHog.
import posthog from 'posthog-js';

export function trackUsersEvent(action: string): void {
	posthog.capture(action);
}
