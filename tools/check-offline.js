// Static check: the stand must not depend on or contact Steam / game services / any external host.
// Run: npm run check   (exit code 1 on any finding)
'use strict';
const fs = require('fs');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const findings = [];
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
for (const k of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
  if (pkg[k] && Object.keys(pkg[k]).length) findings.push(`package.json: ${k} не пуст (${Object.keys(pkg[k]).join(', ')})`);
}
if (fs.existsSync(path.join(ROOT, 'node_modules'))) findings.push('найдена папка node_modules (стенд работает без зависимостей)');

const walk = (dir) => fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]);
// The single documented exception: a manual, read-only, keyless connectivity check (never run by the stand or tests).
const EXCEPTIONS = { [path.join('tools', 'steam-diag.js')]: 'https://api.steampowered.com/ISteamWebAPIUtil/GetServerInfo/v1/', 'steam-diag.bat': 'https://api.steampowered.com/ISteamWebAPIUtil/GetServerInfo/v1/' };
const FILES = ['server.js', 'index.html', 'start-server.bat', 'steam-diag.bat', 'package.json',
  ...['src', 'tools', 'scenarios', 'data'].flatMap((d) => walk(d)).filter((f) => /\.(js|json)$/.test(f) && !f.endsWith('check-offline.js'))];
const ALLOWED_URL = [/^http:\/\/127\.0\.0\.1(:\d+)?/, /^http:\/\/localhost(:\d+)?/, /^http:\/\/www\.w3\.org\/2000\/svg$/, /^https:\/\/nodejs\.org$/, /^http:\/\/\$\{/];
const BANNED = [
  [/steam(community|powered|static|user|-api|games)?\.com|steamcontent|steamserver/i, 'домен Steam'], [/valvesoftware|csgo\.com|counter-strike\.net|faceit|dmarket|skinport|csfloat|buff\.163/i, 'игровой сервис/площадка'],
  [/require\(['"](https?|net|tls|dgram|dns|child_process|http2|worker_threads)['"]\)/, 'сетевой/процессный модуль'], [/new\s+WebSocket|EventSource|sendBeacon|XMLHttpRequest|importScripts/, 'сетевой API браузера'],
  [/steamLoginSecure|sessionid=|access_token|refresh_token|api[_-]?key\s*[:=]|7656119\d{10}/i, 'похоже на реальные учётные данные/SteamID'],
];
for (const f of FILES) {
  const p = path.join(ROOT, f); if (!fs.existsSync(p)) { findings.push(`нет файла ${f}`); continue; }
  const raw = fs.readFileSync(p, 'utf8');
  const allowedUrl = EXCEPTIONS[f];
  if (allowedUrl) {
    const urls = [...new Set(raw.match(/https?:\/\/[^\s"'`)<>]+/g) || [])];
    if (urls.length !== 1 || urls[0] !== allowedUrl) findings.push(`${f}: разрешён только адрес ${allowedUrl}, найдено: ${urls.join(', ')}`);
    const code = raw.replace(/^\s*(\/\/|echo|@echo|rem\b).*$/gim, '');
    if (/[?&](key|access_token|steamid)=|Authorization|Cookie|method:\s*['"](POST|PUT|DELETE|PATCH)/i.test(code)) findings.push(`${f}: ключи, авторизация или изменяющие методы запрещены`);
    if (f.endsWith('.js') && !/process\.argv\.length > 2/.test(raw)) findings.push(`${f}: адрес должен быть зафиксирован (запрет аргументов)`);
  }
  const text = allowedUrl ? raw.split(allowedUrl).join('http://127.0.0.1/allowed-diagnostic') : raw;
  for (const m of text.matchAll(/https?:\/\/[^\s"'`)<>]+/g)) {
    if (!ALLOWED_URL.some((re) => re.test(m[0]))) findings.push(`${f}: внешний адрес ${m[0]}`);
  }
  for (const [re, what] of BANNED) {
    if (f === 'server.js' && what === 'сетевой/процессный модуль' && /require\('http'\)/.test(text)) {
      // server.js may use 'http' only to listen locally; any other network module is still flagged
      if (/require\(['"](https|net|tls|dgram|dns|child_process)['"]\)/.test(text)) findings.push(`${f}: ${what}`);
      continue;
    }
    if (re.test(text)) findings.push(`${f}: ${what} (${text.match(re)[0]})`);
  }
  if (/fetch\(\s*['"`]https?:/.test(text)) findings.push(`${f}: fetch на абсолютный адрес`);
}
const server = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
if (!/const HOST = '127\.0\.0\.1'/.test(server)) findings.push('server.js: сервер слушает не только 127.0.0.1');
const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
if (!/connect-src 'self'/.test(html) || /connect-src[^;]*https?:/.test(html)) findings.push('index.html: CSP разрешает внешние подключения');

// SteamInventoryProvider must stay disabled, network-free and unreferenced by anything that runs
const steamProv = fs.readFileSync(path.join(ROOT, 'src', 'providers', 'SteamInventoryProvider.js'), 'utf8');
if (!/const ENABLED = false;/.test(steamProv)) findings.push('SteamInventoryProvider: ENABLED должен быть false');
if (/fetch|XMLHttpRequest|WebSocket|require\(['"](https?|net|tls)['"]\)|process\.env/.test(steamProv.replace(/^\s*\/\/.*$/gm, ''))) findings.push('SteamInventoryProvider: найден сетевой код или переключатель через окружение');
for (const f of ['server.js', 'index.html', 'src/app.js', 'tools/run-scenarios.js']) if (/steam-diag/.test(fs.readFileSync(path.join(ROOT, f), 'utf8'))) findings.push(`${f}: подключает steam-diag (диагностика запускается только вручную)`);
for (const f of ['server.js', 'index.html', 'src/app.js']) if (/SteamInventoryProvider\.js|require\([^)]*SteamInventoryProvider/.test(fs.readFileSync(path.join(ROOT, f), 'utf8'))) findings.push(`${f}: подключает SteamInventoryProvider`);

if (findings.length) { console.error('НАЙДЕНЫ ПРОБЛЕМЫ:\n - ' + findings.join('\n - ')); process.exit(1); }
console.log(`OK: зависимостей нет, внешних адресов и сетевых API нет, сервер слушает только 127.0.0.1, SteamInventoryProvider выключен и не подключён; единственное исключение — ручная диагностика tools/steam-diag.js (проверено файлов: ${FILES.length})`);
