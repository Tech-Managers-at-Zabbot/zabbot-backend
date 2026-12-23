// @ts-nocheck
// Exercise the real reset service, JWT verification, authorization middleware
// and refresh route with in-memory models and fake delivery. Never connect to DB.
import test from "node:test";
import assert from "node:assert/strict";
import Module from "node:module";
import jwt from "jsonwebtoken";
import bcrypt from "bcryptjs";
import { randomUUID } from "crypto";
import { Op } from "sequelize";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createPasswordResetToken, getPasswordResetUserId, passwordResetDigest, PASSWORD_RESET_MESSAGE, INVALID_RESET_LINK, PASSWORD_RESET_REUSE } from "./passwordResetSecurity";
import { isCurrentPasswordSession, passwordSessionVersion } from "../../../../shared/middleware/passwordSessionVersion";
import { verifyPasswordResetTurnstile, verifySignupTurnstile, verifyLoginTurnstile } from "../../middleware/signupTurnstile.middleware";

const secret = "sec09g-unit-test-secret-not-live";
const id = randomUUID();
const initial = { id, email: "eligible@example.invalid", firstName: "Test", role: "user", password: "old-hash",
  isVerified: true, isActive: true, isBlocked: false, accessToken: "", refreshToken: "old-session", lastPasswordChangeAt: null };
let accounts = [];
let deliveries = [];
let lookups = 0;
let compare = async () => true;
let hash = async () => "new-hash";
let send = async () => {};
let lookupError = null;
let updateError = null;
const config = { APP_JWT_SECRET: secret, PASSWORD_RESET_URL: "https://staging.example.invalid/reset-password",
  NOTIFICATION_SERVICE_ROUTE: "https://notify.example.invalid", PAYMENT_SERVICE_ROUTE: "https://payment.example.invalid" };
const matches = (record, where) => Object.entries(where).every(([key, value]) => {
  if (value && typeof value === "object" && Op.is in value) return record[key] === value[Op.is];
  if (value instanceof Date) return Number(record[key]) === Number(value);
  return record[key] === value;
});
const model = {
  findOne: async ({ where }) => {
    lookups++;
    if (lookupError) throw lookupError;
    const account = accounts.find(row => matches(row, where));
    return account ? { ...account } : null;
  },
  findByPk: async (userId) => {
    const account = accounts.find(row => row.id === userId);
    return account ? { ...account } : null;
  },
  update: async (fields, { where }) => {
    if (updateError) throw updateError;
    const rows = accounts.filter(row => matches(row, where));
    rows.forEach(row => Object.assign(row, fields));
    return [rows.length];
  },
};
const repositories = { getOne: async where => model.findOne({ where }), extractUserDetails: async user => ({ id: user.id }) };
const axios = {
  post: async (url, data, options) => { deliveries.push({ url, data, options }); await send(); },
  get: async () => ({ data: { data: null } }),
};
const errors = {
  withServiceErrorHandling: fn => fn, withControllerErrorHandling: fn => fn,
  createError: (message, statusCode) => ({ message, statusCode, isOperational: true }),
};
const responseUtilities = { handleServicesResponse: (statusCode, message, data) => ({ statusCode, message, data }) };
const defaultExport = value => ({ __esModule: true, default: value });
const fakeNames = new Proxy({}, { get: (_, prop) => String(prop) });
const passthrough = (_req, _res, next) => next();
const controllers = new Proxy({}, { get: () => passthrough });

function loadUnderMocks() {
  const loader = Module._load;
  Module._load = function (request, parent, ...rest) {
    if (request === "axios") return defaultExport(axios);
    if (request === "uuid") return { v4: randomUUID };
    if (request === "passport") return defaultExport({ authenticate: () => passthrough });
    if (request.endsWith("/users/users.entities")) return defaultExport(model);
    if (request.endsWith("/users.repositories")) return defaultExport(repositories);
    if (request.endsWith("/config/config")) return defaultExport(config);
    if (request.endsWith("/utilities/index")) return {
      helperFunctions: {
        comparePasswords: (...args) => compare(...args), hashPassword: (...args) => hash(...args),
        generateToken: ({ data, expires }) => jwt.sign(data, secret, { expiresIn: expires }),
      }, endpointCallsUtilities: {},
    };
    if (request.endsWith("/shared/utilities")) return { errorUtilities: errors, responseUtilities };
    if (request.endsWith("/general.responses")) return { GeneralResponses: fakeNames };
    if (request.endsWith("/otp.responses")) return { OtpResponses: fakeNames };
    if (request.endsWith("/statusCodes.responses")) return {
      SpecialCodeMessage: fakeNames, StatusCodes: { OK: 200, Created: 201, BadRequest: 400, Unauthorized: 401, Forbidden: 403, NotFound: 404, Conflict: 409, InternalServerError: 500 },
    };
    if (request.endsWith("/publicName") || request.endsWith("/outbox") ||
        request.endsWith("/otp.repositories") || request.endsWith("/otp.entities") ||
        request.endsWith("/leaderboard.entities") || request.endsWith("/userLesson/user-lesson") ||
        request.endsWith("/lesson/lesson") || request.endsWith("/userNotification.repositories") ||
        request.endsWith("/userNotificationSettings.entities") || request.endsWith("/user-service-types")) return defaultExport({});
    if (request.endsWith("/joi.validations")) return defaultExport({ inputValidator: () => passthrough });
    if (request === "../../controllers") return { emailAuthControllers: controllers, googleAuthControllers: controllers };
    if (request.endsWith("/authRateLimit.middleware")) return new Proxy({}, { get: () => passthrough });
    if (request.endsWith("/googleRegistrationProof.middleware")) return new Proxy({}, { get: () => passthrough });
    return loader.call(this, request, parent, ...rest);
  };
  try {
    const service = require("./emailAuth.services.ts").default;
    const auth = require("../../../../shared/middleware/authorization.middleware.ts").generalAuthFunction;
    // Explicitly load the TypeScript auth middleware, not a stale checked-in JS build.
    const router = require("../../routes/authRoutes/auth.routes.ts").default;
    return { service, auth, router };
  } finally {
    Module._load = loader;
  }
}
const { service, auth, router } = loadUnderMocks();
const tick = () => new Promise(resolve => setImmediate(resolve));
const reset = () => {
  accounts = [{ ...initial }]; deliveries = []; lookups = 0;
  compare = async () => false; hash = async () => "new-hash"; send = async () => {};
  lookupError = null; updateError = null;
};
const tokenFromMail = (index = 0) => new URL(deliveries[index].data.resetUrl).searchParams.get("token");
const resetPayload = token => ({ token, newPassword: "NewPassword123", confirmNewPassword: "NewPassword123" });
const fixedNow = () => Math.floor(Date.now() / 1000);
const jwtClaims = (payload, algorithm = "HS256") => jwt.sign(Object.fromEntries(Object.entries(payload).filter(([, v]) => v !== undefined)), secret, { algorithm });
function fakeResponse() {
  return { code: 0, body: undefined, headers: {}, status(code) { this.code = code; return this; },
    json(body) { this.body = body; return this; }, setHeader(k, v) { this.headers[k] = v; } };
}

test("B01: reset flag off/on, stripped credential, action/host isolation, replay and outage", async () => {
  const keys = ["ZABBOT_PASSWORD_RESET_TURNSTILE_ENABLED", "ZABBOT_LOGIN_TURNSTILE_ENABLED", "ZABBOT_TURNSTILE_ENABLED", "TURNSTILE_SECRET_KEY", "TURNSTILE_ALLOWED_HOSTNAMES"];
  const saved = keys.map(key => process.env[key]);
  const originalFetch = globalThis.fetch;
  let reply = { success: true, hostname: "staging.example.invalid", action: "password-reset" };
  let calls = 0;
  globalThis.fetch = async () => { calls++; if (reply instanceof Error) throw reply; return { ok: true, json: async () => reply }; };
  const invoke = async (token, middleware = verifyPasswordResetTurnstile) => {
    const request = { body: { email: initial.email, turnstileToken: token } };
    const response = fakeResponse();
    let next = 0;
    await middleware(request, response, () => next++);
    assert.equal("turnstileToken" in request.body, false);
    return [response.code, next];
  };
  try {
    delete process.env.ZABBOT_PASSWORD_RESET_TURNSTILE_ENABLED;
    process.env.ZABBOT_LOGIN_TURNSTILE_ENABLED = "true";
    process.env.ZABBOT_TURNSTILE_ENABLED = "true";
    process.env.TURNSTILE_SECRET_KEY = "fake";
    process.env.TURNSTILE_ALLOWED_HOSTNAMES = "staging.example.invalid";
    assert.deepEqual(await invoke("unused"), [0, 1]);
    assert.equal(calls, 0);
    process.env.ZABBOT_PASSWORD_RESET_TURNSTILE_ENABLED = "true";
    assert.deepEqual(await invoke(undefined), [400, 0]);
    assert.deepEqual(await invoke("x".repeat(2049)), [400, 0]);
    assert.deepEqual(await invoke("valid"), [0, 1]);
    assert.deepEqual(await invoke("valid", verifySignupTurnstile), [400, 0]);
    assert.deepEqual(await invoke("valid", verifyLoginTurnstile), [400, 0]);
    reply.action = "login";
    assert.deepEqual(await invoke("login"), [400, 0]);
    reply.action = "signup";
    assert.deepEqual(await invoke("signup"), [400, 0]);
    reply = { success: true, hostname: "bad.example.invalid", action: "password-reset" };
    assert.deepEqual(await invoke("host"), [400, 0]);
    reply = { success: false, "error-codes": ["timeout-or-duplicate"] };
    assert.deepEqual(await invoke("replay"), [400, 0]);
    reply = new Error("private");
    assert.deepEqual(await invoke("outage"), [503, 0]);
    delete process.env.TURNSTILE_SECRET_KEY;
    assert.deepEqual(await invoke("misconfigured"), [503, 0]);
  } finally {
    globalThis.fetch = originalFetch;
    keys.forEach((k, i) => saved[i] === undefined ? delete process.env[k] : process.env[k] = saved[i]);
  }
});

test("B01: only the reset request route gets the reset challenge, before Joi", () => {
  const route = router.stack.find(layer => layer.route?.path === "/reset-password-request").route;
  assert.equal(route.stack[1].handle, verifyPasswordResetTurnstile);
  assert.equal(route.stack.length, 4);
  assert.ok(router.stack.find(layer => layer.route?.path === "/reset-password").route.stack.every(layer => layer.handle !== verifyPasswordResetTurnstile));
});

test("B02–B03: eligible, unknown, inactive, blocked and unverified yield identical responses before any DB lookup", async () => {
  reset();
  accounts.push(...[
    { isActive: false }, { isBlocked: true }, { isVerified: false }
  ].map((flags, i) => ({ ...initial, ...flags, email: `ineligible${i}@example.invalid`, id: randomUUID() })));
  let release;
  send = () => new Promise(resolve => { release = resolve; });
  for (const email of [initial.email, "unknown@example.invalid", ...accounts.slice(1).map(row => row.email)]) {
    const result = await service.passwordResetRequestService(email);
    assert.deepEqual(result, { statusCode: 201, message: PASSWORD_RESET_MESSAGE, data: undefined });
  }
  assert.equal(lookups, 0);
  assert.equal(deliveries.length, 0);
  await tick();
  assert.equal(lookups, 5);
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].data.email, initial.email);
  assert.equal(deliveries[0].options.timeout, 10000);
  assert.equal(accounts[0].accessToken, passwordResetDigest(tokenFromMail()));
  assert.ok(!accounts[0].accessToken.includes(tokenFromMail()));
  release();
  await tick();
});

test("B05: reset token signature, purpose, UUID claims, required expiry and ten-minute lifetime", () => {
  const token = createPasswordResetToken(id, secret);
  assert.equal(getPasswordResetUserId(token, secret), id);
  const claims = jwt.decode(token);
  assert.equal(claims.exp - claims.iat, 600);
  assert.equal(jwt.decode(token, { complete: true }).header.alg, "HS256");
  const now = fixedNow();
  const payload = { userId: id, purpose: "password-reset", jti: randomUUID(), iat: now, exp: now + 600 };
  for (const invalid of [
    jwtClaims(payload, "HS384"), jwtClaims(payload, "HS512"), jwt.sign(payload, "other-secret"),
    jwtClaims({ ...payload, purpose: "login" }), jwtClaims({ ...payload, jti: undefined }),
    jwtClaims({ ...payload, userId: "wrong" }), jwtClaims({ ...payload, exp: undefined }),
    jwtClaims({ ...payload, exp: now + 601 }), jwtClaims({ ...payload, iat: now - 601, exp: now - 1 }),
    jwtClaims({ ...payload, iat: now + 1, exp: now + 601 }), "not-a-token",
  ]) assert.equal(getPasswordResetUserId(invalid, secret), null);
});

test("B05: latest-only tokens, atomic concurrent consumption, invalidation and replay", async () => {
  reset();
  await service.passwordResetRequestService(initial.email); await tick();
  const old = tokenFromMail();
  await service.passwordResetRequestService(initial.email); await tick();
  const latest = tokenFromMail(1);
  assert.notEqual(old, latest);
  await assert.rejects(service.resetPasswordService(resetPayload(old)), error => error.message === INVALID_RESET_LINK);
  const settled = await Promise.allSettled([service.resetPasswordService(resetPayload(latest)), service.resetPasswordService(resetPayload(latest))]);
  assert.equal(settled.filter(r => r.status === "fulfilled").length, 1);
  assert.equal(settled.filter(r => r.status === "rejected").length, 1);
  assert.equal(accounts[0].password, "new-hash");
  assert.equal(accounts[0].refreshToken, "");
  assert.equal(accounts[0].accessToken, "");
  assert.ok(accounts[0].lastPasswordChangeAt instanceof Date);
  await assert.rejects(service.resetPasswordService(resetPayload(latest)), error => error.message === INVALID_RESET_LINK);
  await tick();
  assert.equal(deliveries.filter(d => d.url.endsWith("password-reset-success")).length, 1);
});

test("B04: old sessions fail even after a new login; same-second fresh version is accepted", async () => {
  reset();
  const stamp = new Date(fixedNow() * 1000 + 123);
  const old = jwtClaims({ userId: id, passwordVersion: 0 });
  const legacy = jwtClaims({ userId: id, iat: fixedNow() });
  const fresh = jwtClaims({ userId: id, passwordVersion: passwordSessionVersion(stamp) });
  accounts[0].lastPasswordChangeAt = stamp;
  accounts[0].refreshToken = "new-session";
  const invoke = async token => {
    const response = fakeResponse(); let next = 0;
    await auth({ headers: { authorization: `Bearer ${token}` } }, response, () => next++);
    return [response.code, next];
  };
  assert.deepEqual(await invoke(old), [403, 0]);
  assert.deepEqual(await invoke(legacy), [403, 0]);
  assert.deepEqual(await invoke(fresh), [0, 1]);
  assert.deepEqual(await invoke(createPasswordResetToken(id, secret)), [401, 0]);
  assert.equal(isCurrentPasswordSession({ iat: fixedNow() + 1 }, stamp), true);
  assert.equal(isCurrentPasswordSession({ iat: fixedNow() }, null), true);
  assert.equal(isCurrentPasswordSession({ purpose: "password-reset", passwordVersion: passwordSessionVersion(stamp) }, stamp), false);
});

test("B04: refresh route rejects stale versions and rotates a current credential", async () => {
  reset();
  const stamp = new Date();
  accounts[0].lastPasswordChangeAt = stamp;
  const old = jwtClaims({ userId: id, passwordVersion: 0 });
  const fresh = jwtClaims({ userId: id, passwordVersion: passwordSessionVersion(stamp), jti: randomUUID() });
  const handler = router.stack.find(layer => layer.route?.path === "/refresh-session").route.stack[0].handle;
  accounts[0].refreshToken = old;
  const staleRes = fakeResponse();
  await handler({ body: { refreshToken: old } }, staleRes);
  assert.equal(staleRes.code, 401);
  accounts[0].refreshToken = fresh;
  const res = fakeResponse();
  await handler({ body: { refreshToken: fresh } }, res);
  assert.equal(res.code, 200);
  assert.equal(jwt.verify(res.body.token, secret).passwordVersion, passwordSessionVersion(stamp));
  assert.equal(accounts[0].refreshToken, res.body.refreshToken);
  assert.notEqual(res.body.refreshToken, fresh);
});

test("B04: concurrent password reset between password verification and session persistence cannot restore old login", async () => {
  reset();
  let release;
  compare = () => new Promise(resolve => { release = resolve; });
  const login = service.loginUserService({ email: initial.email, password: "old", stayLoggedIn: false, timeZone: "UTC" });
  await tick();
  assert.equal(typeof release, "function");
  accounts[0].password = "new-hash";
  accounts[0].lastPasswordChangeAt = new Date();
  accounts[0].refreshToken = "";
  release(true);
  await assert.rejects(login, error => error.statusCode === 401);
  assert.equal(accounts[0].refreshToken, "");
  compare = async () => true;
  const newLogin = await service.loginUserService({ email: initial.email, password: "new", stayLoggedIn: false, timeZone: "UTC" });
  assert.equal(jwt.verify(newLogin.data.token, secret).passwordVersion, passwordSessionVersion(accounts[0].lastPasswordChangeAt));
});

test("B06: delivery/lookup errors cannot leak reset values or change the request response", async () => {
  reset();
  const raw = "secret-email@example.invalid https://example.invalid/reset?token=PRIVATE-RESET-TOKEN";
  const logs = [];
  const original = console.error;
  console.error = (...args) => logs.push(args);
  try {
    send = async () => { throw new Error(raw); };
    assert.equal((await service.passwordResetRequestService(initial.email)).message, PASSWORD_RESET_MESSAGE);
    await tick(); await tick();
    lookupError = new Error(raw);
    assert.equal((await service.passwordResetRequestService(initial.email)).message, PASSWORD_RESET_MESSAGE);
    await tick(); await tick();
    assert.equal(logs.length, 2);
    assert.ok(!JSON.stringify(logs).includes("PRIVATE-RESET-TOKEN"));
    lookupError = null;
    updateError = new Error(raw);
    await assert.rejects(service.resetPasswordService(resetPayload(tokenFromMail())), error => error.statusCode === 500 && !error.message.includes("PRIVATE"));
  } finally {
    console.error = original;
    await tick();
  }
});

test("E1: current password is rejected without consuming link, changing sessions or sending success mail; different password succeeds", async () => {
  reset();
  const current = "CurrentPassword123";
  accounts[0].password = await bcrypt.hash(current, 4);
  compare = (candidate, digest) => bcrypt.compare(candidate, digest);
  hash = candidate => bcrypt.hash(candidate, 4);
  await service.passwordResetRequestService(initial.email); await tick();
  const token = tokenFromMail();
  const before = { ...accounts[0] };
  const same = { token, newPassword: current, confirmNewPassword: current };
  await assert.rejects(service.resetPasswordService(same),
    error => error.statusCode === 409 && error.message === PASSWORD_RESET_REUSE);
  assert.deepEqual(accounts[0], before);
  await tick();
  assert.equal(deliveries.length, 1);
  const result = await service.resetPasswordService(resetPayload(token));
  assert.equal(result.statusCode, 200);
  assert.equal(await bcrypt.compare(current, accounts[0].password), false);
  assert.equal(await bcrypt.compare("NewPassword123", accounts[0].password), true);
  assert.equal(accounts[0].accessToken, "");
  assert.equal(accounts[0].refreshToken, "");
  await tick();
  assert.equal(deliveries.filter(d => d.url.endsWith("password-reset-success")).length, 1);
  await assert.rejects(service.resetPasswordService(same), error => error.message === INVALID_RESET_LINK);
});

test("E1: invalid token never compares passwords; accounts without a password can establish one", async () => {
  reset();
  let comparisons = 0;
  compare = async () => { comparisons++; throw new Error("unexpected comparison"); };
  await assert.rejects(service.resetPasswordService(resetPayload("invalid")), error => error.message === INVALID_RESET_LINK);
  assert.equal(comparisons, 0);
  accounts[0].password = null;
  await service.passwordResetRequestService(initial.email); await tick();
  assert.equal((await service.resetPasswordService(resetPayload(tokenFromMail()))).statusCode, 200);
  assert.equal(comparisons, 0);
  assert.equal(accounts[0].password, "new-hash");
  await tick();
});

test("E1: concurrent password change prevents overwriting a hash that was not compared", async () => {
  reset();
  await service.passwordResetRequestService(initial.email); await tick();
  const token = tokenFromMail();
  hash = async () => {
    accounts[0].password = "concurrently-changed-hash";
    return "new-hash";
  };
  await assert.rejects(service.resetPasswordService(resetPayload(token)), error => error.message === INVALID_RESET_LINK);
  assert.equal(accounts[0].password, "concurrently-changed-hash");
  assert.equal(accounts[0].accessToken, passwordResetDigest(token));
  await tick();
  assert.equal(deliveries.length, 1);
});

test("E1: comparison failure returns generic operational error and preserves reset link/session", async () => {
  reset();
  await service.passwordResetRequestService(initial.email); await tick();
  const before = { ...accounts[0] };
  compare = async () => { throw new Error("private-password-or-hash"); };
  await assert.rejects(service.resetPasswordService(resetPayload(tokenFromMail())), error =>
    error.statusCode === 500 && !error.message.includes("private"));
  assert.deepEqual(accounts[0], before);
  await tick();
  assert.equal(deliveries.length, 1);
});
