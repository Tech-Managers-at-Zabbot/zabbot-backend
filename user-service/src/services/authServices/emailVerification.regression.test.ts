import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const source = readFileSync(join(__dirname, "emailAuth.services.ts"), "utf8");
const verify = source.slice(source.indexOf("const verifyUserAccountService"), source.indexOf("const resendVerificationOtpService"));

test("verification locks account and OTP and consumes before issuing session", () => {
  assert.match(verify, /sequelize\.transaction/);
  assert.equal((verify.match(/lock: transaction\.LOCK\.UPDATE/g) || []).length, 2);
  assert.match(verify, /isUsed: false, expiresAt: \{ \[Op\.gt\]: now \}, attempts: \{ \[Op\.lt\]: 4 \}/);
  assert.ok(verify.indexOf("consumed !== 1") < verify.indexOf("generateToken"));
  assert.match(verify, /user\.update\(\{ isVerified: true, verifiedAt: now, refreshToken \}, \{ transaction \}\)/);
});

test("invalid, expired, exhausted and ineligible requests cannot issue tokens", () => {
  for (const guard of ["!user.isActive", "user.isBlocked", "user.isVerified", "user.registerMethod !== RegisterMethods.EMAIL", "otpData.attempts >= 4", "comparePasswords", "otpData.expiresAt < new Date()"]) {
    assert.ok(verify.indexOf(guard) >= 0 && verify.indexOf(guard) < verify.indexOf("generateToken"), guard);
  }
  assert.match(verify, /attempts: otpData\.attempts \+ 1/);
  assert.match(verify, /stayLoggedIn: false, jti: randomUUID\(\)/);
});
