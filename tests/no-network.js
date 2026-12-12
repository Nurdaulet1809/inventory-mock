// Preloaded before tests: any attempt to reach the network throws.
'use strict';
const block = (name) => () => { throw new Error(`NETWORK BLOCKED in tests: ${name}`); };
for (const mod of ['http', 'https', 'net', 'tls', 'dgram']) {
  const m = require(mod);
  for (const fn of ['request', 'get', 'connect', 'createConnection', 'createSocket']) {
    if (typeof m[fn] === 'function') m[fn] = block(`${mod}.${fn}`);
  }
}
globalThis.fetch = block('fetch');
