# quake-poller

Small Node.js service that polls the USGS one-hour GeoJSON feed, upserts events into SQLite, and exposes the largest recent earthquakes as JSON.

Built as a take-home: the interesting part is surviving bad networks and bad payloads without crashing, then picking the process up again on the next interval.

## 1. How to run it

### Requirements

- Node.js 18+ (LTS). Native `fetch` and `AbortController` are used; there is no `node-fetch` dependency.
- A C++ toolchain for `better-sqlite3` (Python + Visual Studio Build Tools on Windows; `build-essential` on Debian/Ubuntu).

### Local development

```bash
cp .env.example .env          # optional; defaults match the example
npm install
npm test
npm start
```

Then:

```bash
curl http://localhost:3000/earthquakes/top
```

The process polls once immediately on startup, then every `POLL_INTERVAL_MS` (default 5 minutes). Data lives in `data/quakes.db` unless you set `DB_PATH`.

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | HTTP listen port |
| `POLL_INTERVAL_MS` | `300000` | Milliseconds between poll cycles |
| `POLL_TIMEOUT_MS` | `10000` | Hard abort on the USGS fetch |
| `POLL_URL` | USGS `all_hour.geojson` | Override for tests / incident response |
| `DB_PATH` | `./data/quakes.db` | SQLite file |
| `LOOKBACK_MS` | `86400000` | Window for `GET /earthquakes/top` (24h) |
| `TOP_LIMIT` | `50` | Safety cap on that response |

`POLL_URL` is the knob used to exercise failure modes without touching production USGS (see tests below).

### systemd (production)

Paths below assume the app is deployed at `/opt/quake-poller` and the database at `/var/lib/quake-poller`. Adjust the unit file if yours differ.

```bash
sudo useradd --system --home /opt/quake-poller --shell /usr/sbin/nologin quake-poller
sudo mkdir -p /opt/quake-poller /var/lib/quake-poller
sudo rsync -a --exclude node_modules ./ /opt/quake-poller/
sudo chown -R quake-poller:quake-poller /opt/quake-poller /var/lib/quake-poller
cd /opt/quake-poller && sudo -u quake-poller npm install --omit=dev

sudo cp /opt/quake-poller/quake-poller.service /etc/systemd/system/
# edit WorkingDirectory / ExecStart / EnvironmentFile if needed
sudo systemctl daemon-reload
sudo systemctl enable --now quake-poller
```

`WantedBy=multi-user.target` plus `enable` is what makes it come back after a VPS reboot. `Restart=always` / `RestartSec=5` is what makes it come back after a crash.

Logs:

```bash
journalctl -u quake-poller -f
```

Every poll cycle emits one line, either `poll_ok` or a failure type (`timeout`, `network_error`, `http_error`, `parse_error`, `shape_error`, `db_error`).

**Crash vs reboot**

| What died | Who restarts it | How |
|---|---|---|
| Node process (uncaught bug, OOM killer, `kill`) | systemd | `Restart=always` waits `RestartSec=5` and runs `ExecStart` again. The next poll is the startup poll. SQLite WAL + per-cycle transactions mean a mid-write crash does not leave a half-applied batch. |
| Whole VPS | systemd, after boot | `systemctl enable` links the unit into `multi-user.target`, so it starts once the network target is up. Same as a fresh `npm start`. |

A failed *poll* is not a crash. The scheduler keeps firing; systemd is not involved.

## 2. Key decisions and why

**SQLite via `better-sqlite3`.** One writer, modest volume (the hourly feed is tens of events, not millions), and we want a transaction around each cycle with no connection-pool ceremony. Synchronous APIs are a feature here: the poller is already async at the network boundary; the write is a few dozen rows. Zero-config file storage matches "one long-lived process on a VPS."

**Upsert (`ON CONFLICT(id) DO UPDATE`), not `INSERT OR IGNORE`.** USGS revises events. Magnitude, location, and the `updated` timestamp change after the first report. The feature `id` is stable and globally unique, so it is the primary key — but the *row content* is not immutable. Ignoring conflicts would freeze the first (often preliminary) magnitude in our database and serve stale "largest quake" results. An append-only log of every payload would be the right model if we were auditing USGS itself; we are serving current truth for an event, so update-in-place is the correct call. `updated` is stored specifically so a revision is visible.

**10s fetch timeout.** USGS is usually fast; 10s is well above a healthy p99 and well below the 5-minute interval, so a hung TCP connection cannot overlap the next cycle for long. Combined with an in-flight guard, two polls never run at once.

**5-minute interval.** The feed is "all earthquakes in the last hour." Polling much faster mostly re-reads the same set; polling much slower delays first sighting of a new event. 5 minutes is configurable because a reviewer (or a flaky network) may want it shorter.

**`GET /earthquakes/top` shape.** A JSON array of plain objects (`id`, `mag`, `place`, `time`, `updated`, `longitude`, `latitude`, `depth`), last 24 hours, `mag` descending. No envelope, no pagination. `raw_json` stays in SQLite for debugging and is not part of the API. `TOP_LIMIT` exists only so a process that has been up for months cannot dump an unbounded payload; it is not a pagination scheme.

**`setInterval` instead of `node-cron`.** A fixed millisecond interval is what the spec asks for (`POLL_INTERVAL_MS`). Cron would add a dependency and calendar semantics we do not need.

**Read the body as text, then `JSON.parse`.** `.json()` on a 200 HTML page throws a less useful error and makes it harder to log a truncated snippet. Status is checked *before* parse, so a 500 with an HTML body is `http_error`, not `parse_error`.

**WAL + one transaction per cycle.** Crash mid-loop cannot persist a prefix of the batch. The db test covers this: a null `id` in the second row rolls back the first insert of that call.

## 3. What I deliberately left out

- **Auth, users, rate limiting.** Single internal JSON endpoint. Adding a token would imply an attacker model this exercise does not have.
- **ORM / Express / extra frameworks.** The HTTP surface is one GET. `http.createServer` is enough and keeps the review in one file.
- **Docker.** A 15-line Dockerfile would work, but the brief asks for systemd on a VPS. Shipping both usually means neither is documented well. Docker is a fine later add if the host standard is containers.
- **Frontend / HTML view.** The contract is JSON. A static page would be decorative.
- **Pagination, filters, geo queries.** Out of scope; `LOOKBACK_MS` / `TOP_LIMIT` are env defaults, not query params.
- **Schema library (Zod, etc.).** The feed has a handful of fields. A manual check is easier to read in a take-home than a schema file.
- **Metrics / Prometheus.** Structured one-line logs are enough to see `timeout` vs `parse_error` in `journalctl`.
- **Relying on `uncaughtException` as the real fix.** The handlers log and stay up because the brief asked for that net. The poll cycle is wrapped so they should never fire for known failure modes. After a true `uncaughtException`, Node's state can be corrupt — systemd `Restart=always` is the actual recovery if that happens.

## 4. Where I used AI tools, and where I overrode or corrected them

This repo was written in Cursor. Concrete overrides, not "AI helped me code":

1. **Upsert vs ignore.** A first-pass sketch used `INSERT OR IGNORE` (the usual "dedupe" pattern). That would drop USGS magnitude revisions. I switched to `ON CONFLICT(id) DO UPDATE`, stored `updated`, and added a db test that writes mag `4.1` then `4.6` on the same id and asserts one row.
2. **`.json()` vs `.text()` + `JSON.parse`.** The generated fetch helper parsed with `response.json()`. That conflates HTTP errors, HTML bodies, and JSON shape bugs into one throw. I split them into `http_error` / `parse_error` / `shape_error` so logs and tests can tell them apart, and so a parse failure never reaches SQLite.
3. **Overlapping polls.** A naive `setInterval(poll, interval)` will stack cycles if a slow DNS timeout approaches the interval. I added an `inFlight` guard and a last-resort `try/catch` around `pollOnce` so a future bug in the poller still cannot kill the timer.
4. **`uncaughtException` should exit.** Default production advice (and what a model will quote from Node docs) is "log and `process.exit(1)`." The brief explicitly wants the process kept alive as defense in depth. I followed the brief, then documented in this README that systemd restart is the honest recovery and that the poller's own try/catch is the real fix.
5. **Empty `features` is success.** An early shape check treated "no features" as invalid. An empty array is a legal USGS response (quiet hour). Only a missing or non-array `features` is `shape_error`.

## 5. If I ran out of the 3-hour timebox

I did not run out. If I had an extra hour next, in order:

1. A tiny live smoke against the real USGS URL on startup (already possible with `npm start`; I would add it as an optional CI job with a network flag).
2. `ProtectSystem=strict` and a dedicated `ReadWritePaths=` in the unit file, once I knew the host layout.
3. Nothing else from the non-goals list.

## Resilience — what was actually verified

Automated tests (`npm test`, 13 passing) cover the failure modes the brief cares about. They inject a fake `fetch` so they do not depend on USGS being up.

I also ran one live poll against the real USGS URL while writing this (2026-08-13): `poll_ok upserted=5 skipped_features=0 of 5`. That checks the happy path only, not the failure modes — those are the unit tests.

Live against the running process (not mocked fetch): USGS 404 logged `http_error status=404` and example.com logged `parse_error`; in both cases the process stayed up past 10s.

| Failure mode | Test | What it asserts |
|---|---|---|
| Timeout / abort | `test/poller.test.js` — hanging fetch + 20ms timeout | `type=timeout`, `upsertMany` never called |
| Network unreachable | same file — `ENOTFOUND` | `type=network_error`, no write |
| Non-200 | same file — 404 HTML body | `type=http_error`, no write |
| Malformed / non-JSON | same file — 200 with HTML | `type=parse_error`, no write |
| Valid JSON, wrong shape | same file — object without `features` | `type=shape_error`, no write |
| Upsert revises mag | `test/db.test.js` | one row, new magnitude |
| Mid-cycle crash | `test/db.test.js` | transaction rolls back |
| HTTP endpoint | `test/server.test.js` | sorted JSON, 404 on unknown paths |

Those two live runs used:

```bash
# 404
POLL_URL=https://earthquake.usgs.gov/does-not-exist POLL_INTERVAL_MS=60000 npm start
# HTML instead of JSON
POLL_URL=https://example.com/ POLL_INTERVAL_MS=60000 npm start
```

You should see a one-line `http_error` or `parse_error` and the process should keep running until the next interval.

## Project layout

```
src/index.js             entry: HTTP + scheduler + process safety nets
src/poller.js            fetch, timeout, parse, shape check
src/db.js                schema, upsert-in-transaction, top query
src/server.js            GET /earthquakes/top
src/config.js            env + .env file
src/logger.js            one-line timestamped logs
test/*.test.js           resilience + db + HTTP
quake-poller.service     systemd unit
.env.example
```
