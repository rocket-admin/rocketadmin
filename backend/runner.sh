#!/bin/bash
# The API listens only on the loopback interface. Clients must use nginx on port 8080.
# Set BACKEND_LISTEN_HOST to change the address.
export BACKEND_LISTEN_HOST="${BACKEND_LISTEN_HOST:-127.0.0.1}"
node --enable-source-maps dist/src/main.js &
nginx -g "daemon off;" &
wait -n
exit $?
