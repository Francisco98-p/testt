'use strict';

const { log } = require('./logger');

const BODY_SNIPPET = 200;

function snippet(text) {
  if (text == null) return '';
  const s = String(text).replace(/\s+/g, ' ').trim();
  return s.length <= BODY_SNIPPET ? s : `${s.slice(0, BODY_SNIPPET)}…`;
}

function isAbortError(err) {
  return (
    err &&
    (err.name === 'AbortError' || err.code === 'ABORT_ERR')
  );
}

function toNullableNumber(value) {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function toNullableInt(value) {
  const n = toNullableNumber(value);
  return n == null ? null : Math.trunc(n);
}

function toNullableString(value) {
  if (value == null) return null;
  return String(value);
}

/**
 * Lightweight shape check. A valid USGS GeoJSON FeatureCollection has a
 * `features` array; anything else is a cycle skip, not a crash.
 * Individual features missing an `id` are skipped, not fatal.
 */
function parseFeatures(payload) {
  if (payload == null || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, reason: 'payload is not a JSON object' };
  }
  if (!Array.isArray(payload.features)) {
    return { ok: false, reason: 'missing features array' };
  }

  const rows = [];
  let skipped = 0;
  for (const feature of payload.features) {
    if (!feature || typeof feature !== 'object' || feature.id == null || feature.id === '') {
      skipped += 1;
      continue;
    }
    const props = feature.properties && typeof feature.properties === 'object'
      ? feature.properties
      : {};
    const coords =
      feature.geometry && Array.isArray(feature.geometry.coordinates)
        ? feature.geometry.coordinates
        : [];

    rows.push({
      id: String(feature.id),
      mag: toNullableNumber(props.mag),
      place: toNullableString(props.place),
      time: toNullableInt(props.time),
      updated: toNullableInt(props.updated),
      longitude: toNullableNumber(coords[0]),
      latitude: toNullableNumber(coords[1]),
      depth: toNullableNumber(coords[2]),
      raw_json: JSON.stringify(feature),
    });
  }

  return { ok: true, rows, skipped, total: payload.features.length };
}

async function fetchBody(url, timeoutMs, fetchFn) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchFn(url, { signal: controller.signal });
    let body = '';
    try {
      body = await response.text();
    } catch (err) {
      return {
        ok: false,
        type: 'network_error',
        detail: `failed to read body: ${err.message}`,
      };
    }
    return {
      ok: true,
      status: response.status,
      responseOk: Boolean(response.ok),
      body,
    };
  } catch (err) {
    if (isAbortError(err)) {
      return {
        ok: false,
        type: 'timeout',
        detail: `fetch aborted after ${timeoutMs}ms (${url})`,
      };
    }
    return {
      ok: false,
      type: 'network_error',
      detail: `${err && err.message ? err.message : err} (${url})`,
    };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * One poll cycle. Never throws: every failure mode returns `{ ok: false }`
 * after logging, and the database is only touched after a successful parse
 * and shape check.
 */
async function pollOnce({
  url,
  timeoutMs,
  db,
  fetchFn = fetch,
  now = Date.now(),
}) {
  const fetched = await fetchBody(url, timeoutMs, fetchFn);
  if (!fetched.ok) {
    log(fetched.type, fetched.detail);
    return { ok: false, type: fetched.type };
  }

  if (!fetched.responseOk) {
    log(
      'http_error',
      `status=${fetched.status} body="${snippet(fetched.body)}"`,
    );
    return { ok: false, type: 'http_error', status: fetched.status };
  }

  let payload;
  try {
    payload = JSON.parse(fetched.body);
  } catch (err) {
    log(
      'parse_error',
      `${err.message}; body="${snippet(fetched.body)}"`,
    );
    return { ok: false, type: 'parse_error' };
  }

  const parsed = parseFeatures(payload);
  if (!parsed.ok) {
    log('shape_error', parsed.reason);
    return { ok: false, type: 'shape_error' };
  }

  const rows = parsed.rows.map((row) => ({ ...row, fetched_at: now }));
  try {
    const written = db.upsertMany(rows);
    log(
      'poll_ok',
      `upserted=${written} skipped_features=${parsed.skipped} of ${parsed.total}`,
    );
    return { ok: true, written, skipped: parsed.skipped };
  } catch (err) {
    log('db_error', err.message);
    return { ok: false, type: 'db_error' };
  }
}

module.exports = {
  pollOnce,
  parseFeatures,
  snippet,
};
