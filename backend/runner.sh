#!/bin/bash
# In self-hosted mode, the API listens only on the loopback interface. Clients must use nginx on port 8080.
# In SaaS mode, other services connect to port 3000 directly, so the API listens on all interfaces.
# Set BACKEND_LISTEN_HOST to change the address.
if [ -z "$IS_SAAS" ]; then
	export BACKEND_LISTEN_HOST="${BACKEND_LISTEN_HOST:-127.0.0.1}"
fi
node --enable-source-maps dist/src/main.js &
nginx -g "daemon off;" &
wait -n
exit $?
