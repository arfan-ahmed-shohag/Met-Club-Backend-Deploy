import test from "node:test";
import assert from "node:assert/strict";

// Never connect these tests to the application's configured database.
process.env.DATABASE_URL = "postgresql://test:test@127.0.0.1:1/test";
process.env.NODE_ENV = "test";
// What the Docker container sets: host nginx reaches the API through the
// bridge gateway (a private 172.x address), not loopback.
process.env.TRUST_PROXY = "loopback,uniquelocal";

const { default: app } = await import("../src/app.ts");
const trusts = app.get("trust proxy fn");

test("TRUST_PROXY lets the Docker bridge gateway set X-Forwarded-For", () => {
    assert.equal(trusts("127.0.0.1", 0), true);
    assert.equal(trusts("172.18.0.1", 0), true);
});

test("TRUST_PROXY still ignores X-Forwarded-For from public addresses", () => {
    assert.equal(trusts("203.0.113.7", 0), false);
    assert.equal(trusts("8.8.8.8", 0), false);
});
