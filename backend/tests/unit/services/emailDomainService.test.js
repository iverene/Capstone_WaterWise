import { beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";

const dnsError = (code) => Object.assign(new Error(code), { code });
const dns = { mx: [], a: [], aaaa: [] };
const seen = [];

mock.module("node:dns/promises", {
  namedExports: {
    resolveMx: async (domain) => {
      seen.push(domain);
      if (dns.mx instanceof Error) throw dns.mx;
      return dns.mx;
    },
    resolve4: async () => {
      if (dns.a instanceof Error) throw dns.a;
      return dns.a;
    },
    resolve6: async () => {
      if (dns.aaaa instanceof Error) throw dns.aaaa;
      return dns.aaaa;
    },
  },
});

const { verifyEmailDomain } = await import("../../../services/emailDomainService.js");

beforeEach(() => {
  dns.mx = [];
  dns.a = [];
  dns.aaaa = [];
  seen.length = 0;
});

describe("verifyEmailDomain", () => {
  it("accepts a domain with MX records", async () => {
    dns.mx = [{ exchange: "mx.example.com", priority: 10 }];
    await assert.doesNotReject(verifyEmailDomain("user@example.com"));
  });

  it("lower-cases and punycode-encodes the domain before lookup", async () => {
    dns.mx = [{ exchange: "mx" }];
    await verifyEmailDomain("user@BÜCHER.example");
    assert.equal(seen[0], "xn--bcher-kva.example");
  });

  it("accepts implicit MX via an A record when MX is missing", async () => {
    dns.mx = dnsError("ENODATA");
    dns.a = ["93.184.216.34"];
    await assert.doesNotReject(verifyEmailDomain("user@example.com"));
  });

  it("rejects a domain with no MX and no address records (400)", async () => {
    dns.mx = dnsError("ENOTFOUND");
    dns.a = dnsError("ENOTFOUND");
    dns.aaaa = dnsError("ENOTFOUND");
    await assert.rejects(verifyEmailDomain("user@nope.invalid"), (error) => {
      assert.equal(error.statusCode, 400);
      assert.match(error.message, /does not exist/);
      return true;
    });
  });

  it("returns 503 on a DNS outage instead of blaming the user", async () => {
    dns.mx = dnsError("ETIMEOUT");
    await assert.rejects(verifyEmailDomain("user@example.com"), { statusCode: 503 });
  });

  it("returns 503 when the fallback address lookup times out", async () => {
    dns.mx = dnsError("ENODATA");
    dns.a = dnsError("ESERVFAIL");
    dns.aaaa = dnsError("ENODATA");
    await assert.rejects(verifyEmailDomain("user@example.com"), { statusCode: 503 });
  });

  it("rejects an address with an empty domain", async () => {
    await assert.rejects(verifyEmailDomain("user@"), { statusCode: 400, message: /invalid domain/ });
  });
});
