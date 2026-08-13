'use strict';

const config = require('./config');
const { log } = require('./logger');
const { openDb } = require('./db');
const { pollOnce } = require('./poller');
const { createServer } = require('./server');

process.on('uncaughtException', (err) => {
  log('uncaught_exception', err && err.stack ? err.stack : err);
});

process.on('unhandledRejection', (reason) => {
  const detail =
    reason && reason.stack ? reason.stack : String(reason);
  log('unhandled_rejection', detail);
});

const db = openDb(config.dbPath);

let inFlight = false;

async function tick() {
  if (inFlight) {
    log('poll_skip', 'previous cycle still running');
    return;
  }
  inFlight = true;
  try {
    await pollOnce({
      url: config.pollUrl,
      timeoutMs: config.pollTimeoutMs,
      db,
    });
  } catch (err) {
    log('poll_crash', err && err.stack ? err.stack : err);
  } finally {
    inFlight = false;
  }
}

const server = createServer(db, {
  lookbackMs: config.lookbackMs,
  topLimit: config.topLimit,
});

server.listen(config.port, () => {
  log(
    'startup',
    `listening on :${config.port}; polling ${config.pollUrl} every ${config.pollIntervalMs}ms (timeout ${config.pollTimeoutMs}ms); db=${config.dbPath}`,
  );
  tick();
  setInterval(tick, config.pollIntervalMs);
});

function shutdown(signal) {
  log('shutdown', signal);
  server.close(() => {
    db.close();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
