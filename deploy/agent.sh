#!/bin/sh
# Run the agent service beside Nginx and start it again if it ever stops.
(while true; do node /srv/agent/server.mjs; sleep 1; done) &
