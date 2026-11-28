// Import this module before the app modules. `appConfig` reads the environment once, when its module loads.
process.env.TRUSTED_AUTH_HEADER = 'Tailscale-User-Login';
process.env.TRUSTED_AUTH_PROXY_SECRET = 'test-proxy-secret';
process.env.TRUSTED_AUTH_AUTO_CREATE_USERS = 'true';
