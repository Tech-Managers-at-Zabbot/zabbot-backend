import assert from "node:assert/strict";
import { test } from "node:test";
import { checkedAlertUserId, isEligibleAdminAlertUser } from "./workerUser";

const id = "02569f5a-f637-4ecd-acb6-2fcf6c4f650e";
test("uses the UUID from the claimed outbox event", () => {
  assert.equal(checkedAlertUserId({ user_id: id, event_key: `registration:${id}` }), id);
  assert.equal(checkedAlertUserId({ user_id: id, event_key: "subscription:txn-1" }), id);
});
test("rejects absent, invalid and mismatched registration event IDs", () => {
  assert.throws(() => checkedAlertUserId({ event_key: "registration:missing" }));
  assert.throws(() => checkedAlertUserId({ user_id: "abc", event_key: "registration:abc" }));
  assert.throws(() => checkedAlertUserId({ user_id: id, event_key: "registration:another" }));
});
test("only a verified user role is eligible", () => {
  assert.equal(isEligibleAdminAlertUser({ role: "user", isVerified: true }), true);
  assert.equal(isEligibleAdminAlertUser({ role: "admin", isVerified: true }), false);
  assert.equal(isEligibleAdminAlertUser({ role: "user", isVerified: false }), false);
  assert.equal(isEligibleAdminAlertUser(undefined), false);
});
