#!/bin/sh
# Match Docker's resolver on both the default bridge and custom networks.
awk '$1=="nameserver" && $2 ~ /^[0-9.]+$/ {print "resolver " $2 " ipv6=off valid=300s;"; exit}' /etc/resolv.conf > /tmp/scene-resolver.conf
# Run the agent service beside Nginx and start it again if it ever stops.
(while true; do node /srv/agent/server.mjs; sleep 1; done) &
