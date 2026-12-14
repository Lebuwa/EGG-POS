@echo off
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  py -3 -m venv .venv || goto error
)
if not exist ".venv\good-egg-ready" (
  .venv\Scripts\python.exe -m pip install -r requirements.txt || goto error
  echo ready > .venv\good-egg-ready
)
echo Open http://localhost:3000 in your browser. Keep this window open.
.venv\Scripts\python.exe server.py
:error
pause
