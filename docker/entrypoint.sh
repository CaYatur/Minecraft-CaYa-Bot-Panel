#!/bin/sh
# A virtual screen for the bot's screenshots, then the panel as the main process so it gets stop signals.
set -eu
rm -f /tmp/.X99-lock
Xvfb :99 -screen 0 1280x1024x24 -nolisten tcp >/dev/null 2>&1 &
export DISPLAY=:99
exec node server/dist/index.js
