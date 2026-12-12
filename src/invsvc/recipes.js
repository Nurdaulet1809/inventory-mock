// Parsers for the Steam Inventory Service item-definition grammars, as described in the public
// Steamworks "Inventory Schema" page (ссылка: docs/INVENTORY_SERVICE_SIM.md):
//   bundle:   "101x1;102x5"                       (quantity defaults to 1)
//   exchange: "100,101;102x5;103x3,104x3"         (recipes separated by ';', materials by ',')
//             "type:tree*3,quality:fancy"         (tag materials: tag_name:tag_value*quantity)
//   promo:    "owns:440;played:570/15;manual"     (also ach:<name>)
'use strict';

function parseBundle(str) {
  if (!str) return [];
  return String(str).split(';').filter(Boolean).map((part) => {
    const m = part.trim().match(/^(\d+)(?:x(\d+))?$/);
    if (!m) throw new SyntaxError(`bad bundle entry: ${part}`);
    return { itemdefid: Number(m[1]), quantity: m[2] ? Number(m[2]) : 1 };
  });
}

function parseExchange(str) {
  if (!str) return [];
  return String(str).split(';').filter(Boolean).map((recipe) => recipe.split(',').map((mat) => {
    const s = mat.trim();
    let m = s.match(/^(\d+)(?:x(\d+))?$/);
    if (m) return { kind: 'itemdef', itemdefid: Number(m[1]), quantity: m[2] ? Number(m[2]) : 1 };
    m = s.match(/^([A-Za-z0-9_]+):([A-Za-z0-9_]+)(?:\*(\d+))?$/);
    if (m) return { kind: 'tag', name: m[1], value: m[2], quantity: m[3] ? Number(m[3]) : 1 };
    throw new SyntaxError(`bad exchange material: ${s}`);
  }));
}

function parsePromo(str) {
  if (!str) return [];
  return String(str).split(';').filter(Boolean).map((rule) => {
    const s = rule.trim();
    if (s === 'manual') return { kind: 'manual' };
    let m = s.match(/^owns:(\d+)$/); if (m) return { kind: 'owns', appid: Number(m[1]) };
    m = s.match(/^played:(\d+)\/(\d+)$/); if (m) return { kind: 'played', appid: Number(m[1]), minutes: Number(m[2]) };
    m = s.match(/^ach:(.+)$/); if (m) return { kind: 'ach', name: m[1] };
    throw new SyntaxError(`bad promo rule: ${s}`);
  });
}

// "rarity:common;type:tree" -> [{name, value}]
function parseTags(str) {
  if (!str) return [];
  return String(str).split(';').filter(Boolean).map((t) => { const [name, value] = t.split(':'); return { name, value }; });
}

module.exports = { parseBundle, parseExchange, parsePromo, parseTags };
