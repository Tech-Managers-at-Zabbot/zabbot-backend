import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { test } from "node:test";
import { verifyOweServerAttestation } from "./oweAttestation";

test("Òwe accepts correctly signed events only with a configured secret", () => {
  const previous = process.env.ZABBOT_POINTS_OWE_ATTESTATION_SECRET;
  const secret = "q".repeat(48);
  process.env.ZABBOT_POINTS_OWE_ATTESTATION_SECRET = secret;
  try {
    const token = "signed-user-jwt";
    const id = randomUUID();
    const now = 1796070000000;
    const signature = createHmac("sha256", secret)
      .update(token + "\n" + id + "\n" + now + "\nowe-playback").digest("hex");
    assert.equal(verifyOweServerAttestation(token, id, now, signature, now + 1500), true);
    assert.equal(verifyOweServerAttestation(token, id, now, signature, now), false);
    assert.equal(verifyOweServerAttestation("different-user", id, now, signature, now + 1500), false);
    assert.equal(verifyOweServerAttestation(token, randomUUID(), now, signature, now), false);
    assert.equal(verifyOweServerAttestation(token, id, now - 1000000, signature, now), false);
    assert.equal(verifyOweServerAttestation(token, id, now, "bad-signature", now), false);
    process.env.ZABBOT_POINTS_OWE_ATTESTATION_SECRET = "";
    assert.equal(verifyOweServerAttestation(token, id, now, signature, now), false);
  } finally {
    if (previous === undefined) delete process.env.ZABBOT_POINTS_OWE_ATTESTATION_SECRET;
    else process.env.ZABBOT_POINTS_OWE_ATTESTATION_SECRET = previous;
  }
});
