'use strict';

const { logCriticalError } = require('./errorLogger');

/** Führt fn sofort und dann alle ms Millisekunden aus. Läuft ein Durchgang noch, fällt der nächste aus. */
function every(ms, name, fn) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await fn();
    } catch (err) {
      logCriticalError(name, err);
    } finally {
      running = false;
    }
  };
  tick();
  return setInterval(tick, ms);
}

module.exports = { every };
