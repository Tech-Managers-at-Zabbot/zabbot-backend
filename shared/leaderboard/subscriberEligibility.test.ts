import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PUBLIC_LEADERBOARD_ELIGIBILITY_SQL,
  leaderboardScoreColumn,
  leaderboardLimit,
} from "./subscriberEligibility";

test("subscriber policy requires completed or trialing subscription evidence", () => {
  assert.match(PUBLIC_LEADERBOARD_ELIGIBILITY_SQL, /checkout.status IN \('success', 'trialing'\)/);
  assert.match(PUBLIC_LEADERBOARD_ELIGIBILITY_SQL, /checkout."transactionType" = 'subscription'/);
  assert.match(PUBLIC_LEADERBOARD_ELIGIBILITY_SQL, /checkout."refundedAt" IS NULL/);
  assert.match(PUBLIC_LEADERBOARD_ELIGIBILITY_SQL, /"gatewaySubscriptionId"/);
  assert.match(PUBLIC_LEADERBOARD_ELIGIBILITY_SQL, /checkout."planId" = membership."planId"/);
});

test("subscribing learners and admins qualify, but no other role does", () => {
  assert.match(PUBLIC_LEADERBOARD_ELIGIBILITY_SQL, /member\.role IN \('user', 'admin'\)/);
  assert.doesNotMatch(PUBLIC_LEADERBOARD_ELIGIBILITY_SQL, /member\.role = 'user'/);
  assert.match(PUBLIC_LEADERBOARD_ELIGIBILITY_SQL, /checkout\.status IN \('success', 'trialing'\)/);
});

test("historical membership eligibility has no current subscription status or end-date restriction", () => {
  assert.doesNotMatch(PUBLIC_LEADERBOARD_ELIGIBILITY_SQL, /membership.status|membership."endDate"|membership."trialEndsAt"/);
  assert.match(PUBLIC_LEADERBOARD_ELIGIBILITY_SQL, /member."isVerified" = TRUE/);
  assert.match(PUBLIC_LEADERBOARD_ELIGIBILITY_SQL, /member."deletedAt" IS NULL/);
  assert.match(PUBLIC_LEADERBOARD_ELIGIBILITY_SQL, /member."isBlocked" = FALSE/);
});

test("hidden accounts are excluded from every public leaderboard and rank query", () => {
  assert.match(PUBLIC_LEADERBOARD_ELIGIBILITY_SQL, /l\."isVisible" = TRUE/);
  assert.match(PUBLIC_LEADERBOARD_ELIGIBILITY_SQL, /member\.role IN \('user', 'admin'\)/);
  assert.match(PUBLIC_LEADERBOARD_ELIGIBILITY_SQL, /checkout\.status IN \('success', 'trialing'\)/);
});

test("score mapping is accurate for all three tabs", () => {
  assert.equal(leaderboardScoreColumn("daily"), '"dailyScore"');
  assert.equal(leaderboardScoreColumn("weekly"), '"weeklyScore"');
  assert.equal(leaderboardScoreColumn("allTime"), '"allTimeScore"');
});

test("API limit is positive and bounded", () => {
  assert.equal(leaderboardLimit(15), 15);
  assert.equal(leaderboardLimit(undefined), 15);
  assert.equal(leaderboardLimit(0), 1);
  assert.equal(leaderboardLimit(2000), 100);
});
