// Builds index.html from src/index.template.html, inlining data/*.json (keeps UI and tests on the same mock data)
'use strict';
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const json = (f) => JSON.stringify(JSON.parse(fs.readFileSync(path.join(root, 'data', f), 'utf8')));
const html = fs.readFileSync(path.join(root, 'src', 'index.template.html'), 'utf8')
  .replace('/*__ITEMS__*/null', json('mock_items.json'))
  .replace('/*__USERS__*/null', json('mock_users.json'));
fs.writeFileSync(path.join(root, 'index.html'), html);
console.log('index.html built');
