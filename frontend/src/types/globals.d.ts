// Third-party globals injected by index.saas.html (Intercom).
declare global {
	interface Window {
		Intercom?: (command: string, options?: Record<string, unknown>) => void;
		intercomSettings?: Record<string, unknown>;
	}
}

export {};
