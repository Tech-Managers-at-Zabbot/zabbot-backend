// @ts-nocheck
import assert from "node:assert/strict";
import { test } from "node:test";
import Module from "node:module";
import { Op } from "sequelize";

const records: any[] = [];
const calls: any[] = [];
let subscriptionCount = 1;
const original = (Module as any)._load;
const statuses = { ACTIVE: "active", CANCELLING: "cancelling" };
const repo = {
  getOne: async (filter: any) => {
    assert.equal(filter.userId, "learner");
    assert.equal(filter[Op.or].length, 2);
    return records.find(row => row.userId === filter.userId &&
      filter[Op.or].some(clause => row.status === clause.status &&
        (!clause.endDate || (row.endDate != null && row.endDate > clause.endDate[Op.gt])))) ?? null;
  },
};
const defaultExport = (value: any) => ({ __esModule: true, default: value });
(Module as any)._load = function(request, parent, isMain) {
  if (request.endsWith("/shared/leaderboard/ensureLeaderboardRow")) return {};
  if (request.endsWith("/shared/admin-alerts/outbox")) return {};
  if (request === "../../utilities/index" || request === "../index") return {};
  if (request.endsWith("/paymentRepositories/payment.repositories")) return defaultExport({getOne: async () => ({noOfSubscriptions: subscriptionCount})});
  if (request.endsWith("/shared/utilities")) return {
    errorUtilities: { withServiceErrorHandling: fn => fn, createError: (message, statusCode) => Object.assign(new Error(message), {statusCode}) },
    responseUtilities: { handleServicesResponse: (statusCode, message, data) => ({statusCode, message, data}) },
  };
  if (request.endsWith("/statusCodes/statusCodes.responses")) return {StatusCodes: {OK: 200, Conflict: 409, NotFound: 404, BadRequest: 400, InternalServerError: 500}};
  if (request.endsWith("/responses/stripe.responses")) return {StripeResponses: {}};
  if (request.endsWith("/types/payment.types")) return {PaymentOptions: {MONTHLY_SUBSCRIPTION:"monthly", ANNUAL_SUBSCRIPTION:"annual", LIFETIME_SUBSCRIPTION:"lifetime"}};
  if (request.endsWith("/config/stripe.config")) return {stripe: {checkout: {sessions: {create: async params => {calls.push(["stripe", params]); return {id:"cs_test",url:"https://example.invalid"};}}}}};
  if (request.endsWith("/config/config")) return defaultExport({});
  if (request.endsWith("/transactions/transactions")) return {PaymentGateway:{STRIPE:"stripe"},TransactionStatus:{PENDING:"pending"},TransactionType:{SUBSCRIPTION:"subscription"}};
  if (request.endsWith("/subscriptions/userSubscriptions")) return {SubscriptionStatus: statuses};
  if (request.endsWith("/userSubscirptionRepositories/userSubscription.repositories")) return defaultExport(repo);
  if (request.endsWith("/subscriptionRepositories/subscription.repositories")) return defaultExport({getOne: async ({planType}) => ({id:"plan",planType,currency:"USD",price:12.5})});
  if (request.endsWith("/transationRepositories/transaction.repositories")) return defaultExport({create: async data => {calls.push(["transaction",data]);return data;}});
  return original.apply(this, arguments);
};
let service: any;
try {
  service = require("../src/services/stripeServices/stripe.services").default;
} finally {
  (Module as any)._load = original;
}
const future = new Date("2099-01-01");
const past = new Date("2000-01-01");
const row = {userId:"learner",status:"active",endDate:future};
test("active paid, active trial, lifetime and unexpired cancelling subscriptions block every new Stripe plan before side effects", async () => {
  for (const existing of [row,{...row,trialEndsAt:future},{...row,endDate:null},{...row,status:"cancelling"}]) {
    records.splice(0,records.length,existing);
    for (const plan of ["monthly","annual","lifetime"]) {
      calls.length = 0;
      await assert.rejects(service.createCheckoutSession(plan,"learner","test@example.invalid"), error => error.statusCode === 409);
      assert.deepEqual(calls,[]);
    }
  }
});
test("ended cancellation, terminal statuses and another learner do not block checkout; existing trial rules remain", async () => {
  for (const existing of [{...row,status:"cancelling",endDate:past},{...row,status:"cancelling",endDate:new Date()},{...row,status:"cancelled"},{...row,status:"expired"},{...row,userId:"other"}]) {
    records.splice(0,records.length,existing);
    calls.length = 0;
    await service.createCheckoutSession("annual","learner","test@example.invalid");
    assert.equal(calls.length,2);
    assert.equal(calls[0][1].subscription_data,undefined);
  }
  records.length = 0;
  subscriptionCount = 0;
  calls.length = 0;
  await service.createCheckoutSession("monthly","learner","test@example.invalid");
  assert.equal(calls[0][1].subscription_data.trial_period_days,7);
  calls.length = 0;
  await service.createCheckoutSession("lifetime","learner","test@example.invalid");
  assert.equal(calls[0][1].mode,"setup");
  subscriptionCount = 1;
});
