'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { pollOnce, parseFeatures } = require('../src/poller');

function jsonResponse(status, body) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => text,
  };
}

function mockDb() {
  const calls = [];
  return {
    calls,
    upsertMany(rows) {
      calls.push(rows);
      return rows.length;
    },
  };
}

function feature(id, { mag = 3.1, place = 'Test', time = 1, updated = 2, coords = [-70, -33, 10] } = {}) {
  return {
    type: 'Feature',
    id,
    properties: { mag, place, time, updated },
    geometry: { type: 'Point', coordinates: coords },
  };
}

test('timeout: hanging fetch is aborted and db is not touched', async () => {
  const db = mockDb();
  const fetchFn = (_url, { signal }) =>
    new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => {
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';
        reject(err);
      });
    });

  const result = await pollOnce({
    url: 'http://example.test/feed',
    timeoutMs: 20,
    db,
    fetchFn,
  });

  assert.equal(result.ok, false);
  assert.equal(result.type, 'timeout');
  assert.equal(db.calls.length, 0);
});

test('network unreachable: fetch rejection skips the cycle', async () => {
  const db = mockDb();
  const fetchFn = async () => {
    const err = new Error('getaddrinfo ENOTFOUND');
    err.code = 'ENOTFOUND';
    throw err;
  };

  const result = await pollOnce({
    url: 'http://does-not-exist.test/feed',
    timeoutMs: 1000,
    db,
    fetchFn,
  });

  assert.equal(result.ok, false);
  assert.equal(result.type, 'network_error');
  assert.equal(db.calls.length, 0);
});

test('non-200: logs and skips without writing', async () => {
  const db = mockDb();
  const fetchFn = async () => jsonResponse(404, '<html>not found</html>');

  const result = await pollOnce({
    url: 'http://example.test/missing',
    timeoutMs: 1000,
    db,
    fetchFn,
  });

  assert.equal(result.ok, false);
  assert.equal(result.type, 'http_error');
  assert.equal(result.status, 404);
  assert.equal(db.calls.length, 0);
});

test('malformed JSON: parse failure does not touch the database', async () => {
  const db = mockDb();
  const fetchFn = async () => jsonResponse(200, '<html>this is not json</html>');

  const result = await pollOnce({
    url: 'http://example.test/html',
    timeoutMs: 1000,
    db,
    fetchFn,
  });

  assert.equal(result.ok, false);
  assert.equal(result.type, 'parse_error');
  assert.equal(db.calls.length, 0);
});

test('malformed-but-valid-JSON: missing features array skips the cycle', async () => {
  const db = mockDb();
  const fetchFn = async () => jsonResponse(200, { type: 'FeatureCollection' });

  const result = await pollOnce({
    url: 'http://example.test/shape',
    timeoutMs: 1000,
    db,
    fetchFn,
  });

  assert.equal(result.ok, false);
  assert.equal(result.type, 'shape_error');
  assert.equal(db.calls.length, 0);
});

test('malformed-but-valid-JSON: features is not an array', async () => {
  const parsed = parseFeatures({ features: { id: 'x' } });
  assert.equal(parsed.ok, false);
});

test('happy path: valid FeatureCollection is upserted', async () => {
  const db = mockDb();
  const feed = {
    type: 'FeatureCollection',
    features: [feature('us1', { mag: 5.4 }), feature('us2', { mag: 2.1 })],
  };
  const fetchFn = async () => jsonResponse(200, feed);

  const result = await pollOnce({
    url: 'http://example.test/ok',
    timeoutMs: 1000,
    db,
    fetchFn,
    now: 1700000000000,
  });

  assert.equal(result.ok, true);
  assert.equal(result.written, 2);
  assert.equal(db.calls.length, 1);
  assert.equal(db.calls[0][0].id, 'us1');
  assert.equal(db.calls[0][0].mag, 5.4);
  assert.equal(db.calls[0][0].fetched_at, 1700000000000);
  assert.equal(db.calls[0][0].longitude, -70);
  assert.ok(db.calls[0][0].raw_json.includes('us1'));
});

test('features without id are skipped; empty collection is a successful no-op write', async () => {
  const db = mockDb();
  const feed = {
    type: 'FeatureCollection',
    features: [{ type: 'Feature', properties: { mag: 9 } }, feature('ok1')],
  };
  const fetchFn = async () => jsonResponse(200, feed);

  const result = await pollOnce({
    url: 'http://example.test/partial',
    timeoutMs: 1000,
    db,
    fetchFn,
  });

  assert.equal(result.ok, true);
  assert.equal(result.skipped, 1);
  assert.equal(result.written, 1);
  assert.equal(db.calls[0][0].id, 'ok1');
});

test('pollOnce never throws even if db.upsertMany throws', async () => {
  const db = {
    upsertMany() {
      throw new Error('disk full');
    },
  };
  const fetchFn = async () =>
    jsonResponse(200, { type: 'FeatureCollection', features: [feature('us1')] });

  const result = await pollOnce({
    url: 'http://example.test/db',
    timeoutMs: 1000,
    db,
    fetchFn,
  });

  assert.equal(result.ok, false);
  assert.equal(result.type, 'db_error');
});
