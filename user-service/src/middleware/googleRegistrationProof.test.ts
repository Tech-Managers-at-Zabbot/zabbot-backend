import test from "node:test";
import assert from "node:assert/strict";
import { GoogleRegistrationProofStore } from "./googleRegistrationProof.middleware";

test("registration proof is browser-bound, single-use and preserves timezone", () => {
  const store = new GoogleRegistrationProofStore();
  const proof = store.issue("America/New_York", 1000)!;
  const other = store.issue("UTC", 1000)!;
  assert.equal(store.consume(proof.state, other.browser, 1001), null);
  assert.equal(store.consume(undefined, proof.browser, 1001), null);
  assert.equal(store.consume(proof.state, undefined, 1001), null);
  assert.equal(store.consume(proof.state, proof.browser, 1001), "America/New_York");
  assert.equal(store.consume(proof.state, proof.browser, 1002), null);
});

test("expired and unknown proofs fail closed", () => {
  const store = new GoogleRegistrationProofStore();
  const proof = store.issue("UTC", 1000)!;
  assert.equal(store.consume(proof.state, proof.browser, 601000), null);
  assert.equal(store.consume("a".repeat(64), proof.browser, 1001), null);
});
