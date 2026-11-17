import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { publishDataChange, streamDataChanges } from "../../../services/changeEventService.js";

function openStream(clientId) {
  const req = new EventEmitter();
  req.get = (name) => (name === "X-Data-Change-Client" ? clientId : undefined);
  const res = {
    statusCode: 0,
    headers: {},
    chunks: [],
    status(code) {
      this.statusCode = code;
      return this;
    },
    set(headers) {
      Object.assign(this.headers, headers);
    },
    flushHeaders() {},
    write(chunk) {
      this.chunks.push(chunk);
    },
  };
  streamDataChanges(req, res);
  return { req, res, close: () => req.emit("close") };
}

const parseEvents = (chunks) =>
  chunks
    .filter((c) => c.includes("event:"))
    .map((c) => {
      const event = c.match(/event: (.+)/)[1];
      const data = JSON.parse(c.match(/data: (.+)/)[1]);
      return { event, data };
    });

describe("streamDataChanges", () => {
  it("opens an SSE stream and sends a connected event with the current version", () => {
    const stream = openStream("client-a");
    try {
      assert.equal(stream.res.statusCode, 200);
      assert.equal(stream.res.headers["Content-Type"], "text/event-stream");
      assert.equal(stream.res.headers["Cache-Control"], "no-cache, no-transform");
      const [first] = parseEvents(stream.res.chunks);
      assert.equal(first.event, "connected");
      assert.equal(first.data.connected, true);
      assert.equal(typeof first.data.version, "number");
    } finally {
      stream.close();
    }
  });
});

describe("publishDataChange", () => {
  it("broadcasts a data-change with an increasing version to other clients", () => {
    const a = openStream("client-a");
    const b = openStream("client-b");
    try {
      publishDataChange({ actor: { id: 1, role: "admin" }, method: "POST", path: "/api/x", sourceClientId: "client-a" });
      publishDataChange({ actor: { id: 1, role: "admin" }, method: "PUT", path: "/api/y" });
      const events = parseEvents(b.res.chunks).filter((e) => e.event === "data-change");
      assert.equal(events.length, 2);
      assert.ok(events[1].data.version > events[0].data.version);
    } finally {
      a.close();
      b.close();
    }
  });

  it("sends only an acknowledgement to the client that made the change", () => {
    const a = openStream("client-a");
    try {
      publishDataChange({ actor: { id: 1, role: "admin" }, method: "POST", path: "/api/x", sourceClientId: "client-a" });
      const kinds = parseEvents(a.res.chunks).map((e) => e.event);
      assert.deepEqual(kinds, ["connected", "data-change-ack"]);
    } finally {
      a.close();
    }
  });

  it("never leaks actor, method or path to subscribers", () => {
    const a = openStream("client-a");
    try {
      publishDataChange({ actor: { id: 42, role: "super-admin" }, method: "DELETE", path: "/api/consumers/9" });
      const payload = a.res.chunks.at(-1);
      assert.doesNotMatch(payload, /super-admin|DELETE|consumers\/9|"actor"/);
      assert.deepEqual(Object.keys(parseEvents([payload])[0].data).sort(), ["id", "occurredAt", "version"]);
    } finally {
      a.close();
    }
  });

  it("ignores a malformed client id so it cannot suppress broadcasts", () => {
    const evil = openStream("bad id with spaces");
    try {
      publishDataChange({ method: "POST", path: "/x", sourceClientId: "bad id with spaces" });
      assert.equal(parseEvents(evil.res.chunks).at(-1).event, "data-change");
    } finally {
      evil.close();
    }
  });

  it("stops writing to a client after it disconnects", () => {
    const a = openStream("client-a");
    a.close();
    const before = a.res.chunks.length;
    publishDataChange({ method: "POST", path: "/x" });
    assert.equal(a.res.chunks.length, before);
  });
});
