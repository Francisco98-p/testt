'use strict';

const fs = require('fs');
const path = require('path');

function loadDotEnv(filePath) {
  if (!fs.existsSync(filePath)) return;
  const text = fs.readFileSync(filePath, 'utf8');
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq === -1) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = val;
  }
}

loadDotEnv(path.join(__dirname, '..', '.env'));

function intEnv(name, fallback) {
  const n = Number.parseInt(process.env[name], 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

module.exports = {
  port: intEnv('PORT', 3000),
  pollIntervalMs: intEnv('POLL_INTERVAL_MS', 5 * 60 * 1000),
  pollTimeoutMs: intEnv('POLL_TIMEOUT_MS', 10_000),
  pollUrl:
    process.env.POLL_URL ||
    'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_hour.geojson',
  dbPath: process.env.DB_PATH || path.join(__dirname, '..', 'data', 'quakes.db'),
  lookbackMs: intEnv('LOOKBACK_MS', 24 * 60 * 60 * 1000),
  topLimit: intEnv('TOP_LIMIT', 50),
};
