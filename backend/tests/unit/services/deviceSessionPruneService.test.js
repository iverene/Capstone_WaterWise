import { afterEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { backendUrl } from "../../helpers/mockSupabase.js";

let pruneImpl = async () => 3;
const pruneCalls = [];
mock.module(backendUrl("models/deviceFingerprintModels.js"), {
  namedExports: {
    deleteExpiredDeviceFingerprints: (...args) => {
      pruneCalls.push(args);
      return pruneImpl();
    },
  },
});

const { startDeviceSessionPruneScheduler } = await import("../../../services/deviceSessionPruneService.js");

let stop;
afterEach(() => {
  stop?.();
  mock.timers.reset();
  pruneCalls.length = 0;
  delete process.env.DEVICE_SESSION_PRUNE_INTERVAL_MS;
  mock.restoreAll();
});

describe("startDeviceSessionPruneScheduler", () => {
  it("prunes immediately on start and then once a day by default", async () => {
    mock.method(console, "log", () => {});
    mock.timers.enable({ apis: ["setInterval"] });
    stop = startDeviceSessionPruneScheduler();
    await Promise.resolve();
    assert.equal(pruneCalls.length, 1);

    mock.timers.tick(24 * 60 * 60 * 1000 - 1);
    assert.equal(pruneCalls.length, 1);
    mock.timers.tick(1);
    assert.equal(pruneCalls.length, 2);
  });

  it("ignores an interval shorter than one hour", async () => {
    mock.method(console, "log", () => {});
    process.env.DEVICE_SESSION_PRUNE_INTERVAL_MS = "1000";
    mock.timers.enable({ apis: ["setInterval"] });
    stop = startDeviceSessionPruneScheduler();
    mock.timers.tick(60 * 60 * 1000);
    assert.equal(pruneCalls.length, 1);
  });

  it("honours a valid custom interval", async () => {
    mock.method(console, "log", () => {});
    process.env.DEVICE_SESSION_PRUNE_INTERVAL_MS = String(2 * 60 * 60 * 1000);
    mock.timers.enable({ apis: ["setInterval"] });
    stop = startDeviceSessionPruneScheduler();
    await Promise.resolve();
    mock.timers.tick(2 * 60 * 60 * 1000);
    assert.equal(pruneCalls.length, 2);
  });

  it("logs and survives a pruning failure", async () => {
    const errors = [];
    mock.method(console, "error", (...args) => errors.push(args.join(" ")));
    pruneImpl = async () => {
      throw new Error("db down");
    };
    stop = startDeviceSessionPruneScheduler();
    await new Promise((resolve) => setImmediate(resolve));
    assert.match(errors[0], /Device session pruning failed: db down/);
    pruneImpl = async () => 3;
  });

  it("returns a stop function that clears the timer", async () => {
    mock.method(console, "log", () => {});
    mock.timers.enable({ apis: ["setInterval"] });
    stop = startDeviceSessionPruneScheduler();
    stop();
    mock.timers.tick(48 * 60 * 60 * 1000);
    assert.equal(pruneCalls.length, 1);
  });
});
