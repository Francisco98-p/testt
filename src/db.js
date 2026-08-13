'use strict';

const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const UPSERT_SQL = `
INSERT INTO earthquakes (
  id, mag, place, time, updated,
  longitude, latitude, depth, raw_json, fetched_at
) VALUES (
  @id, @mag, @place, @time, @updated,
  @longitude, @latitude, @depth, @raw_json, @fetched_at
)
ON CONFLICT(id) DO UPDATE SET
  mag        = excluded.mag,
  place      = excluded.place,
  time       = excluded.time,
  updated    = excluded.updated,
  longitude  = excluded.longitude,
  latitude   = excluded.latitude,
  depth      = excluded.depth,
  raw_json   = excluded.raw_json,
  fetched_at = excluded.fetched_at
`;

function openDb(dbPath) {
  const dir = path.dirname(dbPath);
  if (dbPath !== ':memory:' && dir && dir !== '.') {
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS earthquakes (
      id         TEXT PRIMARY KEY,
      mag        REAL,
      place      TEXT,
      time       INTEGER,
      updated    INTEGER,
      longitude  REAL,
      latitude   REAL,
      depth      REAL,
      raw_json   TEXT NOT NULL,
      fetched_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_earthquakes_time_mag
      ON earthquakes (time, mag);
  `);

  const upsertOne = db.prepare(UPSERT_SQL);
  const upsertMany = db.transaction((rows) => {
    for (const row of rows) upsertOne.run(row);
    return rows.length;
  });

  const selectTop = db.prepare(`
    SELECT id, mag, place, time, updated, longitude, latitude, depth
    FROM earthquakes
    WHERE time IS NOT NULL AND time >= ?
    ORDER BY mag DESC
    LIMIT ?
  `);

  return {
    upsertMany(rows) {
      if (!rows.length) return 0;
      return upsertMany(rows);
    },
    getTop({ sinceMs, limit }) {
      return selectTop.all(sinceMs, limit);
    },
    close() {
      db.close();
    },
    _raw: db,
  };
}

module.exports = { openDb };
