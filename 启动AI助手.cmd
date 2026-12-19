@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在启动陶仙居图文工坊 AI 服务...
start "" "http://127.0.0.1:8731/%E8%AE%BE%E8%AE%A1%E6%BA%90%E6%96%87%E4%BB%B6/%E5%B7%A5%E5%9D%8A.html"
node server.mjs
pause
