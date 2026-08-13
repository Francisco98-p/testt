'use strict';

const http = require('http');
const { log } = require('./logger');

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function pathnameOf(req) {
  try {
    return new URL(req.url, 'http://localhost').pathname;
  } catch {
    return req.url || '';
  }
}

function createServer(db, { lookbackMs, topLimit }) {
  return http.createServer((req, res) => {
    const pathname = pathnameOf(req);

    if (req.method === 'GET' && pathname === '/earthquakes/top') {
      try {
        const sinceMs = Date.now() - lookbackMs;
        const rows = db.getTop({ sinceMs, limit: topLimit });
        sendJson(res, 200, rows);
      } catch (err) {
        log('http_error', `GET /earthquakes/top failed: ${err.message}`);
        sendJson(res, 500, { error: 'internal_error' });
      }
      return;
    }

    sendJson(res, 404, { error: 'not_found' });
  });
}

module.exports = { createServer };
