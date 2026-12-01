import assert from "node:assert/strict";
import { test } from "node:test";
import { dailyGoalCreditDecision } from "./dailyGoalAchievementPolicy";

const now = new Date("2026-12-01T02:00:00.000Z");
const timezone = "America/New_York"; // Nov 30 at 9 pm local

test("uncompleted daily word is eligible on learner's local calendar day", () => {
  assert.equal(dailyGoalCreditDecision({isCompleted:false,date:"2026-11-30"},timezone,now),"eligible");
});

test("replaying a completed daily goal never awards another achievement day", () => {
  assert.equal(dailyGoalCreditDecision({isCompleted:true,date:"2026-11-30"},timezone,now),"already_complete");
});

test("stale or future goals cannot earn a new streak day", () => {
  assert.equal(dailyGoalCreditDecision({isCompleted:false,date:"2026-11-29"},timezone,now),"wrong_day");
  assert.equal(dailyGoalCreditDecision({isCompleted:false,date:"2026-12-01"},timezone,now),"wrong_day");
});

test("missing or foreign user's goal cannot be accepted", () => {
  assert.equal(dailyGoalCreditDecision(null,timezone,now),"missing");
});

test("Date and string representations use consistent calendar days", () => {
  assert.equal(dailyGoalCreditDecision({isCompleted:false,date:new Date("2026-11-30T00:00:00Z")},timezone,now),"eligible");
});

test("UTC and non-UTC local calendar boundaries are intentionally different", () => {
  assert.equal(dailyGoalCreditDecision({isCompleted:false,date:"2026-12-01"},"UTC",now),"eligible");
  assert.equal(dailyGoalCreditDecision({isCompleted:false,date:"2026-11-30"},"UTC",now),"wrong_day");
});
