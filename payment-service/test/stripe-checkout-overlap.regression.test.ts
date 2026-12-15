// @ts-nocheck
import assert from "node:assert/strict";
import { test } from "node:test";
import Module from "node:module";
import { Op } from "sequelize";

const records: any[] = [];
const calls: any[] = [];
let subscriptionCount = 1;
let billing = false;
const sub = {id:"sub_test",customer:"cus_test",status:"trialing",metadata:{},schedule:null};
let schedule:any;
let intent:any = {status:"succeeded",customer:"cus_test",payment_method:"pm_new"};
const current = {id:"local",gatewaySubscriptionId:"sub_test",planId:"plan",endDate:new Date("2099-01-01")};
const original = (Module as any)._load;
const statuses = { ACTIVE: "active", CANCELLING: "cancelling" };
const repo = {
  getCurrentForBilling: async () => billing ? current : null,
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
  if (request.endsWith("/paymentRepositories/payment.repositories")) return defaultExport({getOne: async () => ({noOfSubscriptions: subscriptionCount,stripeCustomerId:"cus_test"})});
  if (request.endsWith("/shared/utilities")) return {
    errorUtilities: { withServiceErrorHandling: fn => fn, createError: (message, statusCode) => Object.assign(new Error(message), {statusCode}) },
    responseUtilities: { handleServicesResponse: (statusCode, message, data) => ({statusCode, message, data}) },
  };
  if (request.endsWith("/statusCodes/statusCodes.responses")) return {StatusCodes: {OK: 200, Conflict: 409, NotFound: 404, BadRequest: 400, InternalServerError: 500}};
  if (request.endsWith("/responses/stripe.responses")) return {StripeResponses: {}};
  if (request.endsWith("/types/payment.types")) return {PaymentOptions: {MONTHLY_SUBSCRIPTION:"monthly", ANNUAL_SUBSCRIPTION:"annual", LIFETIME_SUBSCRIPTION:"lifetime"}};
  if (request.endsWith("/config/databases")) return {users_service_db:{transaction:async fn=>fn({}),query:async()=>[{locked:true}]}};
  if (request.endsWith("/usersRepositories/users.repositories")) return defaultExport({getOne:async()=>({stripeCustomerId:"cus_test"})});
  if (request.endsWith("/config/stripe.config")) return {stripe: {
    subscriptions:{retrieve:async()=>sub,update:async(id,params,opts)=>{calls.push(["subscription",id,params,opts]);Object.assign(sub.metadata,params.metadata);}},
    setupIntents:{retrieve:async()=>intent},
    paymentMethods:{retrieve:async(id)=>({id,customer:"cus_test"})},
    subscriptionSchedules:{retrieve:async()=>schedule,update:async(id,params,opts)=>{calls.push(["schedule",id,params,opts]);return {...schedule,...params};}},
    checkout: {sessions: {create: async params => {calls.push(["stripe", params]); return {id:"cs_test",url:"https://example.invalid"};}}}}};
  if (request.endsWith("/config/config")) return defaultExport({});
  if (request.endsWith("/transactions/transactions")) return {PaymentGateway:{STRIPE:"stripe"},TransactionStatus:{PENDING:"pending",SUCCESS:"success",TRIALING:"trialing"},TransactionType:{SUBSCRIPTION:"subscription"}};
  if (request.endsWith("/subscriptions/userSubscriptions")) return {SubscriptionStatus: statuses};
  if (request.endsWith("/userSubscirptionRepositories/userSubscription.repositories")) return defaultExport(repo);
  if (request.endsWith("/subscriptionRepositories/subscription.repositories")) return defaultExport({getOne: async ({planType}) => ({id:"plan",planType:planType??"monthly",currency:"USD",price:12.5})});
  if (request.endsWith("/transationRepositories/transaction.repositories")) return defaultExport({getOne:async()=>billing?{}:null,create: async data => {calls.push(["transaction",data]);return data;}});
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

test("payment update preserves scheduled prices, dates, tax and cancellation; stale and duplicate events do not write", async()=>{
  billing=true;
  const load = Module._load;
  Module._load = function(request,parent,isMain){
    if(request.endsWith("/config/databases")) return {users_service_db:{transaction:async fn=>fn({}),query:async()=>[{locked:true}]}};
    return load.apply(this,arguments);
  };
  try {
    for(const end_behavior of ["release","cancel"]){
      sub.metadata={};sub.schedule="sub_sched_test";
      const phases=[{start_date:100,end_date:200,trial_end:200,items:[{price:"price_month",quantity:1}],collection_method:"charge_automatically",automatic_tax:{enabled:true},metadata:{keep:"yes"}}];
      if(end_behavior==="release") phases.push({start_date:200,end_date:300,items:[{price:"price_year",quantity:1}],collection_method:"charge_automatically",automatic_tax:{enabled:true},metadata:{keep:"future"},billing_cycle_anchor:"phase_start"});
      schedule={id:sub.schedule,status:"active",subscription:sub.id,metadata:{zabbotRecurringChange:"v1",zabbotScheduleId:sub.schedule},current_phase:{start_date:100,end_date:200},end_behavior,phases};
      const session={id:"cs_update",mode:"setup",status:"complete",customer:"cus_test",setup_intent:"seti_test",created:1000,metadata:{purpose:"recurring_payment_method_update",userId:"learner",subscriptionId:sub.id}};
      calls.length=0;
      await service.handleCheckoutSessionCompleted(session);
      assert.equal(calls.length,2);
      const params=calls[0][2];
      assert.equal(params.end_behavior,end_behavior);
      assert.equal(params.proration_behavior,"none");
      assert.deepEqual(params.phases,phases.map(p=>({...p,default_payment_method:"pm_new",proration_behavior:"none"})));
      assert.equal(calls[1][2].default_payment_method,"pm_new");
      assert.equal(calls[1][2].proration_behavior,"none");
      await service.handleCheckoutSessionCompleted(session);
      await service.handleCheckoutSessionCompleted({...session,id:"cs_old",created:999});
      assert.equal(calls.length,2);
      sub.metadata={};schedule.metadata={};calls.length=0;
      await assert.rejects(service.handleCheckoutSessionCompleted(session),/schedule could not be verified/);
      assert.equal(calls.length,0);
      sub.schedule=null;intent={...intent,status:"requires_payment_method"};
      await assert.rejects(service.handleCheckoutSessionCompleted(session),/verification failed/);
      assert.equal(calls.length,0);
      intent={...intent,status:"succeeded"};
    }
  } finally {billing=false;sub.schedule=null;Module._load=load;}
});
