'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { createServer } = require('../src/server');

test('GET /earthquakes/top returns JSON sorted by mag', async (t) => {
  const db = openDb(':memory:');
  const now = Date.now();
  db.upsertMany([
    {
      id: 'a',
      mag: 2,
      place: 'A',
      time: now - 1000,
      updated: now,
      longitude: 1,
      latitude: 2,
      depth: 3,
      raw_json: '{}',
      fetched_at: now,
    },
    {
      id: 'b',
      mag: 5,
      place: 'B',
      time: now - 2000,
      updated: now,
      longitude: 4,
      latitude: 5,
      depth: 6,
      raw_json: '{}',
      fetched_at: now,
    },
  ]);

  const server = createServer(db, { lookbackMs: 24 * 60 * 60 * 1000, topLimit: 50 });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.close();
    db.close();
  });

  const { port } = server.address();
  const res = await fetch(`http://127.0.0.1:${port}/earthquakes/top`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body[0].id, 'b');
  assert.equal(body[1].id, 'a');
  assert.equal(body[0].raw_json, undefined);

  const missing = await fetch(`http://127.0.0.1:${port}/nope`);
  assert.equal(missing.status, 404);
});
