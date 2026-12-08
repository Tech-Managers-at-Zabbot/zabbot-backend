import assert from "node:assert/strict";
import { test } from "node:test";
import { quizCanSkipPaidEntitlement } from "./quizAccessPolicy";
import { FREE_PREVIEW_LESSON_ID } from "./freePreview";

test("free introductory lesson quizzes remain accessible to authenticated free learners", () => {
  assert.equal(quizCanSkipPaidEntitlement("user", FREE_PREVIEW_LESSON_ID), true);
  assert.equal(quizCanSkipPaidEntitlement("user", "premium-lesson"), false);
  assert.equal(quizCanSkipPaidEntitlement("admin", "premium-lesson"), true);
  assert.equal(quizCanSkipPaidEntitlement(undefined, "premium-lesson"), false);
});
