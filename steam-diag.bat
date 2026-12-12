@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js не найден. Установите LTS-версию и запустите снова. & pause & exit /b 1)
echo Один запрос только на чтение к публичному методу Steam Web API (без ключа и входа):
echo   GET https://api.steampowered.com/ISteamWebAPIUtil/GetServerInfo/v1/
echo.
node tools\steam-diag.js
echo.
pause
