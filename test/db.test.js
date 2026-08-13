'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');

function row(id, extra = {}) {
  return {
    id,
    mag: 3,
    place: 'Somewhere',
    time: 1_700_000_000_000,
    updated: 1_700_000_000_100,
    longitude: -70,
    latitude: -33,
    depth: 10,
    raw_json: JSON.stringify({ id }),
    fetched_at: 1_700_000_100_000,
    ...extra,
  };
}

test('upsert updates magnitude on conflict instead of duplicating', () => {
  const db = openDb(':memory:');
  try {
    db.upsertMany([row('us1', { mag: 4.1, updated: 10 })]);
    db.upsertMany([row('us1', { mag: 4.6, updated: 20, fetched_at: 99 })]);

    const stored = db._raw.prepare('SELECT mag, updated, fetched_at FROM earthquakes WHERE id = ?').get('us1');
    const count = db._raw.prepare('SELECT COUNT(*) AS n FROM earthquakes').get().n;

    assert.equal(count, 1);
    assert.equal(stored.mag, 4.6);
    assert.equal(stored.updated, 20);
    assert.equal(stored.fetched_at, 99);
  } finally {
    db.close();
  }
});

test('transaction rolls back if a write fails mid-cycle', () => {
  const db = openDb(':memory:');
  try {
    db.upsertMany([row('keep')]);

    assert.throws(() => {
      // raw_json is NOT NULL — second row fails, first insert of this call must roll back
      db.upsertMany([row('ok2'), { ...row('bad'), raw_json: null }]);
    });

    const ids = db._raw.prepare('SELECT id FROM earthquakes ORDER BY id').all().map((r) => r.id);
    assert.deepEqual(ids, ['keep']);
  } finally {
    db.close();
  }
});

test('getTop returns last-window events sorted by mag desc', () => {
  const db = openDb(':memory:');
  try {
    const now = Date.now();
    db.upsertMany([
      row('old', { mag: 9, time: now - 48 * 60 * 60 * 1000 }),
      row('small', { mag: 2.1, time: now - 1000 }),
      row('big', { mag: 6.2, time: now - 2000 }),
      row('mid', { mag: 4.0, time: now - 3000 }),
    ]);

    const top = db.getTop({ sinceMs: now - 24 * 60 * 60 * 1000, limit: 50 });
    assert.deepEqual(top.map((r) => r.id), ['big', 'mid', 'small']);
    assert.equal(top[0].mag, 6.2);
  } finally {
    db.close();
  }
});
