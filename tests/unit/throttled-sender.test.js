import test from "node:test";
import assert from "node:assert/strict";
import { createThrottledSender } from "../../extension/lib/throttled-sender.js";
import { deferred } from "./helpers.js";

function fixture() {
  let time = 0;
  let nextId = 0;
  const tasks = new Map();
  const calls = [];
  const successes = [];
  const errors = [];
  const sender = createThrottledSender({
    now: () => time,
    timers: {
      setTimeout(fn, delay) { const id = ++nextId; tasks.set(id, { fn, at: time + delay }); return id; },
      clearTimeout(id) { tasks.delete(id); },
    },
    send(value) { const result = deferred(); calls.push({ value, ...result }); return result.promise; },
    onSuccess: (value) => successes.push(value),
    onError: (error) => errors.push(error.message),
  });
  return {
    sender, calls, successes, errors,
    tick(ms) { time += ms; for (const [id, task] of tasks) if (task.at <= time) { tasks.delete(id); task.fn(); } },
  };
}

test("sends leading value then coalesces trailing inputs within 50ms", () => {
  const f = fixture();
  f.sender.schedule(80);
  f.sender.schedule(60);
  f.sender.schedule(40);
  assert.deepEqual(f.calls.map((call) => call.value), [80]);
  f.tick(49);
  assert.equal(f.calls.length, 1);
  f.tick(1);
  assert.deepEqual(f.calls.map((call) => call.value), [80, 40]);
});

test("flush dispatches final value immediately, even with an in-flight request", () => {
  const f = fixture();
  f.sender.schedule(80);
  f.sender.schedule(0);
  f.sender.flush();
  assert.deepEqual(f.calls.map((call) => call.value), [80, 0]);
  f.tick(100);
  assert.equal(f.calls.length, 2);
});

test("out-of-order old responses do not overwrite the newest UI state", async () => {
  const f = fixture();
  f.sender.schedule(80);
  f.sender.schedule(20);
  f.sender.flush();
  f.calls[1].resolve(20);
  await Promise.resolve();
  f.calls[0].resolve(80);
  await Promise.resolve();
  assert.deepEqual(f.successes, [20]);
});

test("only the latest error is shown and later updates can recover", async () => {
  const f = fixture();
  f.sender.schedule(80);
  f.sender.schedule(20);
  f.sender.flush();
  f.calls[0].reject(new Error("stale"));
  f.calls[1].reject(new Error("latest"));
  await Promise.resolve();
  assert.deepEqual(f.errors, ["latest"]);
  f.tick(60);
  f.sender.schedule(100);
  f.calls[2].resolve(100);
  await Promise.resolve();
  assert.deepEqual(f.successes, [100]);
});