@echo off
title MAKFAST Web Workspace
cd /d "%~dp0docs"
echo Starting MAKFAST Unified Web App at http://127.0.0.1:8080 ...
start "" http://127.0.0.1:8080
py -m http.server 8080 --bind 127.0.0.1
if errorlevel 1 python -m http.server 8080 --bind 127.0.0.1
pause
