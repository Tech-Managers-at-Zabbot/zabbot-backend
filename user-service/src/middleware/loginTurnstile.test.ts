import test from "node:test";
import assert from "node:assert/strict";
import { verifyLoginTurnstile, verifySignupTurnstile } from "./signupTurnstile.middleware";

test("login challenge enforcement, action binding and failure handling", async () => {
  const keys = ["ZABBOT_LOGIN_TURNSTILE_ENABLED", "ZABBOT_TURNSTILE_ENABLED", "TURNSTILE_SECRET_KEY", "TURNSTILE_ALLOWED_HOSTNAMES"];
  const saved = keys.map(key => process.env[key]);
  const originalFetch = globalThis.fetch;
  let calls = 0;
  let reply: any = { success: true, hostname: "staging.example.com", action: "login" };
  globalThis.fetch = (async () => {
    calls++;
    if (reply instanceof Error) throw reply;
    return { ok: true, json: async () => reply } as any;
  }) as typeof fetch;
  const invoke = async (token: unknown, middleware = verifyLoginTurnstile) => {
    const request: any = { body: { email: "test@example.com", turnstileToken: token } };
    let status = 0, next = 0;
    const response: any = { setHeader() {}, status(value: number) { status = value; return this; }, json() {} };
    await middleware(request, response, () => { next++; });
    assert.equal("turnstileToken" in request.body, false);
    return { status, next };
  };
  try {
    process.env.ZABBOT_LOGIN_TURNSTILE_ENABLED = "false";
    process.env.ZABBOT_TURNSTILE_ENABLED = "true";
    process.env.TURNSTILE_SECRET_KEY = "test-secret";
    process.env.TURNSTILE_ALLOWED_HOSTNAMES = "staging.example.com";
    assert.deepEqual(await invoke(undefined), { status: 0, next: 1 });
    assert.equal(calls, 0);
    process.env.ZABBOT_LOGIN_TURNSTILE_ENABLED = "true";
    assert.deepEqual(await invoke(undefined), { status: 400, next: 0 });
    assert.deepEqual(await invoke("x".repeat(2049)), { status: 400, next: 0 });
    assert.deepEqual(await invoke("valid"), { status: 0, next: 1 });
    assert.deepEqual(await invoke("valid", verifySignupTurnstile), { status: 400, next: 0 });
    reply.action = "signup";
    assert.deepEqual(await invoke("signup-token"), { status: 400, next: 0 });
    assert.deepEqual(await invoke("signup-token", verifySignupTurnstile), { status: 0, next: 1 });
    reply = { success: true, hostname: "wrong.example.com", action: "login" };
    assert.deepEqual(await invoke("wrong-host"), { status: 400, next: 0 });
    reply = { success: false, "error-codes": ["timeout-or-duplicate"] };
    assert.deepEqual(await invoke("replayed"), { status: 400, next: 0 });
    reply = new Error("network");
    assert.deepEqual(await invoke("unavailable"), { status: 503, next: 0 });
    delete process.env.TURNSTILE_SECRET_KEY;
    assert.deepEqual(await invoke("missing-secret"), { status: 503, next: 0 });
  } finally {
    globalThis.fetch = originalFetch;
    keys.forEach((key, i) => { if (saved[i] === undefined) delete process.env[key]; else process.env[key] = saved[i]; });
  }
});
