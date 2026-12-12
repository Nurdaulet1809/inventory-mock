@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js не найден. Установите с https://nodejs.org и запустите снова. & pause & exit /b 1)
echo Запуск тестового сервера макета инвентаря...
start "" http://127.0.0.1:8080
node server.js
pause
