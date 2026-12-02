#!/bin/sh
# Runs as root only long enough to hand the volume to the node user (Fly mounts volumes owned by root), then
# replaces itself with the launcher running as node, so no process of the demo runs as root.
set -eu
mkdir -p /data
chown node:node /data
cd /app
exec setpriv --reuid=node --regid=node --init-groups node demo/shop/dist/scripts/hosted.js
