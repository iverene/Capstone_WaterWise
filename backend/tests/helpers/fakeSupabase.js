// A chainable, recording stand-in for the Supabase JS client.
//
// Every `supabase.from(table)...` chain is recorded as a Query. Awaiting the
// chain resolves with the first registered responder that returns a value for
// that query, otherwise a sensible empty default.
//
//   const db = createFakeSupabase();
//   db.respond("consumers", (q) => q.isSelect && { data: [{ id: 1 }], error: null });
//   ... run code ...
//   db.queries("consumers")[0].op("eq") // => ["id", 1]

const MUTATIONS = ["insert", "update", "upsert", "delete"];

export class Query {
  constructor(kind, target, args = []) {
    this.kind = kind; // "table" | "rpc"
    this.table = kind === "table" ? target : null;
    this.fn = kind === "rpc" ? target : null;
    this.rpcArgs = kind === "rpc" ? args[0] : undefined;
    this.ops = [];
  }

  record(name, args) {
    this.ops.push([name, args]);
  }

  has(name) {
    return this.ops.some(([op]) => op === name);
  }

  /** Arguments of the first call of `name`, or undefined. */
  op(name) {
    return this.ops.find(([op]) => op === name)?.[1];
  }

  /** Arguments of every call of `name`. */
  all(name) {
    return this.ops.filter(([op]) => op === name).map(([, args]) => args);
  }

  /** Value passed to `.eq(column, value)` for the given column. */
  eq(column) {
    return this.all("eq").find(([col]) => col === column)?.[1];
  }

  get mutation() {
    return MUTATIONS.find((name) => this.has(name)) ?? null;
  }

  get isSelect() {
    return this.mutation === null && this.kind === "table";
  }

  get isInsert() { return this.has("insert"); }
  get isUpdate() { return this.has("update"); }
  get isUpsert() { return this.has("upsert"); }
  get isDelete() { return this.has("delete"); }

  /** Payload passed to insert/update/upsert. */
  get payload() {
    const name = ["insert", "update", "upsert"].find((n) => this.has(n));
    return name ? this.op(name)[0] : undefined;
  }

  get isSingle() {
    return this.has("single") || this.has("maybeSingle");
  }
}

function defaultResponse(query) {
  if (query.has("single")) {
    return { data: null, error: { code: "PGRST116", message: "No rows found" } };
  }
  if (query.isSingle) return { data: null, error: null };
  if (query.kind === "rpc") return { data: null, error: null };
  return { data: [], error: null, count: 0 };
}

export function createFakeSupabase() {
  const log = [];
  let responders = [];

  const resolveQuery = (query) => {
    for (const responder of responders) {
      if (responder.target !== "*" && responder.target !== (query.table ?? `rpc:${query.fn}`)) continue;
      const result = responder.handler(query);
      if (result === undefined || result === false || result === null) continue;
      if (responder.once) responders = responders.filter((r) => r !== responder);
      return typeof result === "object" && ("data" in result || "error" in result)
        ? result
        : { data: result, error: null };
    }
    return defaultResponse(query);
  };

  const makeBuilder = (query) => {
    const builder = new Proxy(
      {},
      {
        get(_target, prop) {
          if (prop === "then") {
            return (resolve, reject) => {
              try {
                const result = resolveQuery(query);
                if (result instanceof Error) return reject(result);
                return Promise.resolve(structuredClone(result)).then(resolve, reject);
              } catch (error) {
                return reject ? reject(error) : Promise.reject(error);
              }
            };
          }
          if (prop === "catch" || prop === "finally") {
            return (...args) => Promise.resolve(resolveQuery(query))[prop](...args);
          }
          if (typeof prop === "symbol") return undefined;
          return (...args) => {
            query.record(prop, args);
            return builder;
          };
        },
      },
    );
    return builder;
  };

  const client = {
    from(table) {
      const query = new Query("table", table);
      log.push(query);
      return makeBuilder(query);
    },
    rpc(fn, ...args) {
      const query = new Query("rpc", fn, args);
      log.push(query);
      return makeBuilder(query);
    },
  };

  return {
    client,
    /**
     * Register a responder. `target` is a table name, `rpc:<fn>` or "*".
     * The handler returns `{ data, error }`, a bare data value, or undefined
     * to fall through to the next responder.
     */
    respond(target, handler, { once = false } = {}) {
      const fn = typeof handler === "function" ? handler : () => handler;
      responders.push({ target, handler: fn, once });
      return this;
    },
    respondOnce(target, handler) {
      return this.respond(target, handler, { once: true });
    },
    queries(target) {
      if (!target) return [...log];
      return log.filter((q) => (q.table ?? `rpc:${q.fn}`) === target);
    },
    reset() {
      log.length = 0;
      responders = [];
    },
  };
}

export const ok = (data, extra = {}) => ({ data, error: null, ...extra });
export const fail = (message = "database error", code = "XX000") => ({
  data: null,
  error: { message, code },
});
