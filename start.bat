@echo off
echo Starting LAN Share...
:: To share a folder, either:
::   1. Pass it as an argument:  node server.js "C:\Users\You\Videos"
::   2. Create a config.json (copy config.example.json and edit it)
::   3. Set env var:  set SHARE_FOLDER=C:\Users\You\Videos
node server.js
pause
