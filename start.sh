#!/bin/bash
# To share a folder, either:
#   1. Pass it as an argument:  bash start.sh /path/to/folder
#   2. Create a config.json (copy config.example.json and edit it)
#   3. Set env var:  SHARE_FOLDER=/path/to/folder node server.js
echo "Starting LAN Share..."
node server.js "$1"
