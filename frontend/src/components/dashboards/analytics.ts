// The charts and dashboards pages report every event to PostHog.
import posthog from 'posthog-js';

export function trackDashboardsEvent(action: string): void {
	posthog.capture(action);
}
