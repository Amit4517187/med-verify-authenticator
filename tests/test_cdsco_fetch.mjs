import assert from "node:assert/strict";
import test from "node:test";
import handler from "../api/cdsco-fetch.js";

function createMockRes() {
  const headers = {};
  return {
    statusCode: 200,
    headers,
    body: null,
    setHeader(k, v) {
      headers[k.toLowerCase()] = v;
    },
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(obj) {
      this.body = obj;
      return this;
    },
    send(buf) {
      this.body = buf;
      return this;
    },
  };
}

test("rejects missing or invalid secret with 401", async () => {
  process.env.CDSCO_RELAY_SECRET = "my-secret";
  const res = createMockRes();
  await handler(
    { method: "GET", headers: { "x-relay-secret": "wrong" }, query: { url: "https://www.cdsco.gov.in/" } },
    res
  );
  assert.equal(res.statusCode, 401);
});

test("rejects non-cdsco host with 400", async () => {
  process.env.CDSCO_RELAY_SECRET = "my-secret";
  const res = createMockRes();
  await handler(
    { method: "GET", headers: { "x-relay-secret": "my-secret" }, query: { url: "https://evil.example.com/" } },
    res
  );
  assert.equal(res.statusCode, 400);
});

test("rejects unapproved redirect target", async () => {
  process.env.CDSCO_RELAY_SECRET = "my-secret";
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => ({
    status: 302,
    headers: new Headers({ location: "https://evil.example.com/trap.pdf" }),
  });

  try {
    const res = createMockRes();
    await handler(
      { method: "GET", headers: { "x-relay-secret": "my-secret" }, query: { url: "https://www.cdsco.gov.in/a" } },
      res
    );
    assert.equal(res.statusCode, 502);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("relays approved cdsco response with X-Final-Url", async () => {
  process.env.CDSCO_RELAY_SECRET = "my-secret";
  const origFetch = globalThis.fetch;
  const pdfBytes = Buffer.from("%PDF-1.4\nhello");
  globalThis.fetch = async () => ({
    status: 200,
    ok: true,
    headers: new Headers({ "content-type": "application/pdf", "content-length": String(pdfBytes.length) }),
    arrayBuffer: async () => pdfBytes,
  });

  try {
    const res = createMockRes();
    await handler(
      {
        method: "GET",
        headers: { "x-relay-secret": "my-secret" },
        query: { url: "https://www.cdsco.gov.in/test.pdf" },
      },
      res
    );
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers["x-final-url"], "https://www.cdsco.gov.in/test.pdf");
    assert.equal(Buffer.compare(res.body, pdfBytes), 0);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("aborts chunked stream without Content-Length when exceeding 4.4MB", async () => {
  process.env.CDSCO_RELAY_SECRET = "my-secret";
  const origFetch = globalThis.fetch;
  let cancelled = false;
  let pulls = 0;
  const stream = new ReadableStream({
    pull(controller) {
      pulls += 1;
      controller.enqueue(new Uint8Array(1_500_000));
    },
    cancel() {
      cancelled = true;
    },
  });
  globalThis.fetch = async () => ({
    status: 200,
    ok: true,
    headers: new Headers({ "content-type": "application/pdf" }),
    body: stream,
  });

  try {
    const res = createMockRes();
    await handler(
      {
        method: "GET",
        headers: { "x-relay-secret": "my-secret" },
        query: { url: "https://www.cdsco.gov.in/huge.pdf" },
      },
      res
    );
    assert.equal(res.statusCode, 413);
    assert.equal(cancelled, true);
    assert.ok(pulls <= 4);
  } finally {
    globalThis.fetch = origFetch;
  }
});
