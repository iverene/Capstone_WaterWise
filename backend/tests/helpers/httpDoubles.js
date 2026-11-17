// Minimal Express req/res doubles for middleware unit tests.
import { EventEmitter } from "node:events";

export function fakeReq({
  method = "GET",
  path = "/",
  originalUrl,
  ip = "127.0.0.1",
  headers = {},
  body = {},
  params = {},
  query = {},
  user,
} = {}) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return {
    method,
    path,
    originalUrl: originalUrl ?? path,
    ip,
    body,
    params,
    query,
    user,
    headers: lower,
    cookies: {},
    socket: { remoteAddress: ip },
    get(name) {
      return lower[String(name).toLowerCase()];
    },
  };
}

export function fakeRes() {
  const res = new EventEmitter();
  res.statusCode = 200;
  res.headers = {};
  res.body = undefined;
  res.setHeader = (name, value) => {
    res.headers[name] = value;
  };
  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (body) => {
    res.body = body;
    return res;
  };
  res.finish = (statusCode = res.statusCode) => {
    res.statusCode = statusCode;
    res.emit("finish");
  };
  return res;
}
