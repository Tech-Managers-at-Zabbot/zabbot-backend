import assert from "node:assert/strict";
import { test } from "node:test";
import { alertEventKey, retrySeconds, isNewCompletedCheckout } from "./alertPolicy";

test("registration and checkout event keys are deterministic", () => {
  assert.equal(alertEventKey("registration", "user-1"), "registration:user-1");
  assert.equal(alertEventKey("registration", "user-1"), alertEventKey("registration", "user-1"));
  assert.equal(alertEventKey("subscription", "user-1", "txn-2"), "subscription:txn-2");
  assert.throws(() => alertEventKey("subscription", "user-1"), /Missing checkout/);
});
test("new checkout alerts exclude pending, failed and renewals", () => {
  assert.equal(isNewCompletedCheckout({ transactionType: "subscription", status: "trialing" }), true);
  assert.equal(isNewCompletedCheckout({ transactionType: "subscription", status: "success" }), true);
  assert.equal(isNewCompletedCheckout({ transactionType: "subscription", status: "pending" }), false);
  assert.equal(isNewCompletedCheckout({ transactionType: "subscription", status: "failed" }), false);
  assert.equal(isNewCompletedCheckout({ transactionType: "renewal", status: "success" }), false);
});
test("retry uses bounded exponential backoff", () => {
  assert.equal(retrySeconds(1), 30);
  assert.equal(retrySeconds(2), 60);
  assert.equal(retrySeconds(3), 120);
  assert.equal(retrySeconds(20), 3600);
});
