'use strict';

function log(type, detail) {
  const ts = new Date().toISOString();
  const msg = detail == null ? '' : String(detail);
  console.log(`[${ts}] ${type}: ${msg}`);
}

module.exports = { log };
