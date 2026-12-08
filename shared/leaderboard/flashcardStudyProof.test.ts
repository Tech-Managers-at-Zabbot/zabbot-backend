import assert from "node:assert/strict";
import { test } from "node:test";
import { issueFlashcardStudyTicket, verifyFlashcardStudyTicket } from "./flashcardStudyProof";

test("flashcard study token binds learner, session, card and elapsed time", () => {
  const old = process.env.ZABBOT_POINTS_OWE_ATTESTATION_SECRET;
  process.env.ZABBOT_POINTS_OWE_ATTESTATION_SECRET = "z".repeat(48);
  try {
    const issued = 1796070000000;
    const ticket = issueFlashcardStudyTicket("learner", "session", "card", issued);
    assert.equal(verifyFlashcardStudyTicket("learner", "session", "card", ticket, issued + 700), true);
    assert.equal(verifyFlashcardStudyTicket("learner", "session", "card", ticket, issued + 100), false);
    assert.equal(verifyFlashcardStudyTicket("other", "session", "card", ticket, issued + 700), false);
    assert.equal(verifyFlashcardStudyTicket("learner", "other", "card", ticket, issued + 700), false);
    assert.equal(verifyFlashcardStudyTicket("learner", "session", "other", ticket, issued + 700), false);
    assert.equal(verifyFlashcardStudyTicket("learner", "session", "card", ticket, issued + 31 * 60_000), false);
  } finally {
    if (old === undefined) delete process.env.ZABBOT_POINTS_OWE_ATTESTATION_SECRET;
    else process.env.ZABBOT_POINTS_OWE_ATTESTATION_SECRET = old;
  }
});
