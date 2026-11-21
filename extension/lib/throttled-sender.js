export function createThrottledSender({ send, onSuccess, onError, delay = 50, now = Date.now, timers = globalThis }) {
  let pending = null;
  let timer = null;
  let lastSent = -Infinity;
  let revision = 0;

  function flush() {
    if (timer !== null) timers.clearTimeout(timer);
    timer = null;
    if (!pending) return;
    const request = pending;
    pending = null;
    lastSent = now();
    // Call send immediately: a range "change" must dispatch its final value
    // even when earlier requests are still in flight or the popup is closing.
    let result;
    try { result = send(request.value); }
    catch (error) { result = Promise.reject(error); }
    Promise.resolve(result).then(
      (value) => { if (request.revision === revision) onSuccess(value); },
      (error) => { if (request.revision === revision) onError(error); },
    );
  }

  return {
    schedule(value) {
      pending = { value, revision: ++revision };
      const wait = delay - (now() - lastSent);
      if (wait <= 0) flush();
      else if (timer === null) timer = timers.setTimeout(flush, wait);
    },
    flush,
  };
}