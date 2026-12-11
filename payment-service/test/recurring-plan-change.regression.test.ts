// @ts-nocheck
import assert from "node:assert/strict";
import { test } from "node:test";
import { scheduleRecurringChange, scheduledInvoicePlan, PlanChangeConflict, cancelWithRecurringSchedule, withRecurringBillingLock, readRecurringChangeOptions } from "../src/services/stripeServices/recurringPlanChange";

process.env.MONTHLY_SUBSCRIPTION_PRICE_ID = "price_month";
process.env.ANNUAL_SUBSCRIPTION_PRICE_ID = "price_year";
const now = 1900000000, end = now + 86400;
function fixture(source = "monthly", trial = false) {
  const target = source === "monthly" ? "annual" : "monthly";
  const currentPrice = source === "monthly" ? "price_month" : "price_year";
  const targetPrice = target === "monthly" ? "price_month" : "price_year";
  const amount = target === "monthly" ? 12.5 : 112.5;
  const sub = { id:"sub_test", status:trial ? "trialing" : "active", schedule:null,
    collection_method:"charge_automatically", default_payment_method:"pm_test",
    trial_end:trial ? end : null, items:{data:[{price:{id:currentPrice,product:"prod_"+source,type:"recurring",active:true,
      billing_scheme:"per_unit",currency:"usd",unit_amount:source==="monthly"?1250:11250,
      recurring:{interval:source==="monthly"?"month":"year",interval_count:1,usage_type:"licensed"}},quantity:1,current_period_end:end}]} };
  const original = {id:"sub_sched_test",status:"active",subscription:sub.id,metadata:{},end_behavior:"release",
    current_phase:{start_date:now-86400,end_date:end},
    phases:[{start_date:now-86400,end_date:end,trial_end:trial?end:null,items:[{price:currentPrice,quantity:1}]}]};
  if(trial) original.phases.push({start_date:end,end_date:end+(source==="monthly"?2678400:31536000),trial_end:null,items:[{price:currentPrice,quantity:1}]});
  let actual = original;
  const calls = [];
  const behavior = { failUpdate:false, timeoutAfterUpdate:false, failCreate:false, foreign:false };
  const gateway = {
    subscriptions:{retrieve:async()=>({...sub})},
    prices:{retrieve:async(id)=>id===currentPrice?{...sub.items.data[0].price,id:currentPrice,product:"prod_"+source,active:true}:({id,active:true,type:"recurring",currency:"usd",unit_amount:amount*100,
      recurring:{interval:target==="monthly"?"month":"year",interval_count:1}})},
    subscriptionSchedules:{
      create:async(params,opts)=>{calls.push(["create",params,opts]); if(behavior.failCreate||sub.schedule)throw Error("create failed");sub.schedule=original.id;return original;},
      update:async(id,params,opts)=>{calls.push(["update",params,opts]);if(behavior.failUpdate)throw Error("update failed");actual={...original,...params};if(behavior.timeoutAfterUpdate)throw Error("timeout");return actual;},
      retrieve:async()=>behavior.foreign?{...actual,subscription:"sub_other"}:actual,
      release:async(id,params,opts)=>{calls.push(["release",id,opts]);sub.schedule=null;return {...actual,status:"released"};}
    }
  };
  const input = {subscriptionId:sub.id,currentPlan:source,targetPlan:target,targetAmount:amount,currency:"USD",accessEnd:new Date(end*1000),now};
  return {gateway,input,sub,calls,behavior,targetPrice,currentPrice,original};
}
test("both directions preserve current paid period and schedule only the target price at renewal",async()=>{
  for(const source of ["monthly","annual"]){
    const f=fixture(source);
    const result=await scheduleRecurringChange(f.gateway,f.input);
    assert.equal(result.amountDueToday,0);
    assert.equal(result.effectiveAt,new Date(end*1000).toISOString());
    assert.equal(result.nextPaymentAmount,f.input.targetAmount);
    const [create,update]=f.calls;
    assert.deepEqual(create[1],{from_subscription:"sub_test"});
    assert.ok(create[2].idempotencyKey);
    assert.ok(update[2].idempotencyKey);
    const params=update[1];
    assert.equal(params.end_behavior,"release");
    assert.equal(params.proration_behavior,"none");
    assert.equal(params.phases[0].items[0].price,f.currentPrice);
    assert.equal(params.phases[0].end_date,end);
    assert.equal(params.phases[1].start_date,end);
    assert.equal(params.phases[1].items[0].price,f.targetPrice);
    assert.equal(params.phases[1].proration_behavior,"none");
    assert.equal(params.phases[1].billing_cycle_anchor,"phase_start");
    assert.equal(params.phases[1].trial_end,undefined);
    assert.equal(params.phases[1].default_payment_method,"pm_test");
  }
});
test("existing trial is preserved, no new trial is added",async()=>{
  const f=fixture("monthly",true);
  await scheduleRecurringChange(f.gateway,f.input);
  assert.equal(f.calls[1][1].phases[0].trial_end,end);
  assert.equal(f.calls[1][1].phases[1].trial_end,undefined);
});
test("cancelled, cancelling, existing schedule, same plan, stale dates and invalid price are rejected before scheduling",async()=>{
  for(const patch of [{status:"canceled"},{cancel_at_period_end:true},{schedule:"sub_sched_other"},{status:"past_due"}]){
    const f=fixture();Object.assign(f.sub,patch);
    await assert.rejects(scheduleRecurringChange(f.gateway,f.input),PlanChangeConflict);assert.equal(f.calls.length,0);
  }
  for(const patch of [{targetPlan:"monthly"},{accessEnd:new Date(now*1000)},{targetAmount:1}]){
    const f=fixture();Object.assign(f.input,patch);
    await assert.rejects(scheduleRecurringChange(f.gateway,f.input),PlanChangeConflict);assert.equal(f.calls.length,0);
  }
});
test("concurrent duplicate requests attach at most one schedule; sequential duplicate is rejected",async()=>{
  const f=fixture();
  const results=await Promise.allSettled([scheduleRecurringChange(f.gateway,f.input),scheduleRecurringChange(f.gateway,f.input)]);
  assert.equal(results.filter(r=>r.status==="fulfilled").length,1);
  assert.equal(f.calls.filter(c=>c[0]==="update").length,1);
  await assert.rejects(scheduleRecurringChange(f.gateway,f.input),PlanChangeConflict);
});
test("failed update releases only the unmodified schedule; ambiguous successful update is recovered",async()=>{
  const f=fixture();f.behavior.failUpdate=true;
  await assert.rejects(scheduleRecurringChange(f.gateway,f.input),/update failed/);
  assert.equal(f.sub.schedule,null);assert.equal(f.calls.at(-1)[0],"release");
  const g=fixture();g.behavior.timeoutAfterUpdate=true;
  assert.equal((await scheduleRecurringChange(g.gateway,g.input)).scheduleId,"sub_sched_test");
  assert.equal(g.calls.some(c=>c[0]==="release"),false);
  const h=fixture();h.behavior.failUpdate=true;h.behavior.foreign=true;
  await assert.rejects(scheduleRecurringChange(h.gateway,h.input),/reconciliation/);
  assert.equal(h.calls.some(c=>c[0]==="release"),false);
});
const invoice = () => ({parent:{subscription_details:{subscription:"sub_test",metadata:{zabbotRecurringChange:"v1",zabbotTargetPlan:"annual",zabbotEffectiveAt:String(end),zabbotScheduleId:"sub_sched_test"}}},lines:{data:[{pricing:{price_details:{price:"price_year"}},period:{start:end,end:end+31536000}}]}});
test("invoice plan derives from signed invoice phase snapshot and billed price; invalid or prorated phases fail closed",()=>{
  assert.equal(scheduledInvoicePlan(invoice()).plan,"annual");
  assert.equal(scheduledInvoicePlan({lines:{data:[]}}),null);
  for(const mutate of [i=>i.lines.data[0].pricing.price_details.price="price_month",i=>i.lines.data[0].period.start=end-1,i=>i.lines.data[0].proration=true,i=>i.lines.has_more=true]){
    const i=invoice();mutate(i);assert.throws(()=>scheduledInvoicePlan(i));
  }
});

import Module from "node:module";
import { decideSubscriptionEntitlement } from "../../shared/subscription-gating/entitlementDecision";

test("scheduled invoice reconciliation preserves old access on failure, switches only on paid retry, and ignores duplicate or stale events", async () => {
  const dbTx = { LOCK: { UPDATE: "UPDATE" } };
  const plans = {
    month: { id: "month", planType: "monthly", currency: "USD" },
    year: { id: "year", planType: "annual", currency: "USD" },
  };
  const current = {
    id: "local_sub", userId: "learner", gatewaySubscriptionId: "sub_test",
    planId: "month", status: "active", startDate: new Date((now-86400)*1000),
    endDate: new Date(end*1000), trialEndsAt: null,
    update: async function(data, opts) { assert.equal(opts.transaction, dbTx); Object.assign(this, data); },
  };
  const initialSubscription = {...current};
  const records = new Map();
  const createdIds = new Set();
  let commits = 0, rollbacks = 0, failSubscriptionUpdate = false;
  const db = { transaction: async fn => {
    const before = {...current};
    const saved = [...records].map(([k,v])=>[k,{...v}]);
    try { await fn(dbTx); commits++; }
    catch (e) { Object.assign(current,before); records.clear(); for(const [k,v] of saved) records.set(k,v); rollbacks++; throw e; }
  }};
  const originalLoad = Module._load;
  const def = value => ({__esModule:true,default:value});
  Module._load = function(request, parent, isMain) {
    if (request.endsWith("/config/databases")) return {users_service_db:db};
    if (request.endsWith("/subscriptions/userSubscriptions")) return {
      ...def({findOne:async opts=>{
        assert.equal(opts.transaction,dbTx); assert.equal(opts.lock,"UPDATE");
        assert.equal(opts.where.gatewaySubscriptionId,"sub_test");
        return current;
      }}), SubscriptionStatus:{ACTIVE:"active",FAILED:"failed",CANCELLING:"cancelling"}
    };
    if (request.endsWith("/subscriptions/subscriptions")) return def({
      findByPk:async id=>plans[id],
      findOne:async opts=>Object.values(plans).find(p=>p.planType===opts.where.planType)
    });
    if (request.endsWith("/transactions/transactions")) return {
      ...def({
        findOne:async opts=>records.get(opts.where.gatewayTransactionId)??null,
        create:async (data,opts)=>{
          assert.equal(opts.transaction,dbTx);
          assert.ok(!records.has(data.gatewayTransactionId));
          // PostgreSQL requires a real UUID, not the ORM default marker.
          assert.match(data.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
          assert.ok(!createdIds.has(data.id));
          createdIds.add(data.id);
          const row={...data,update:async function(next,opts){assert.equal(opts.transaction,dbTx);assert.ok(!Object.hasOwn(next,"id"));Object.assign(this,next);}};
          records.set(data.gatewayTransactionId,row);return row;
        }
      }), PaymentGateway:{STRIPE:"stripe"},TransactionStatus:{SUCCESS:"success",FAILED:"failed",REFUNDED:"refunded",CANCELLED:"cancelled"},TransactionType:{RENEWAL:"renewal"}
    };
    return originalLoad.apply(this,arguments);
  };
  let reconcile;
  try { reconcile=require("../src/services/stripeServices/recurringPlanChangeInvoice").reconcileRecurringChangeInvoice; }
  finally { Module._load=originalLoad; }
  const paid = {...invoice(),id:"in_transition",customer:"cus_test",currency:"usd",amount_paid:11250,amount_due:11250,
    amount_remaining:0,status:"paid",status_transitions:{paid_at:end+1}};
  const failed = {...paid,status:"open",amount_paid:0,amount_remaining:11250};
  const oldEvidence = {planId:"month",status:"success",subscriptionId:"sub_test",paidAt:new Date((now-86400)*1000),billingPeriodEnd:new Date(end*1000)};
  const access = (at) => decideSubscriptionEntitlement([current],{month:"monthly",year:"annual"},[
    oldEvidence,...[...records.values()].map(r=>({planId:r.planId,status:r.status,subscriptionId:r.gatewaySubscriptionId,paidAt:r.paidAt,billingPeriodEnd:r.metadata.stripePeriodEnd}))
  ],new Date(at*1000));
  assert.equal(access(now).hasAccess,true);
  assert.equal(await reconcile(failed,false),true);
  assert.equal(current.planId,"month");
  assert.equal(current.endDate.getTime(),end*1000);
  assert.equal(records.get(paid.id).status,"failed");
  const failedTransactionId = records.get(paid.id).id;
  assert.equal(access(end+2).hasAccess,false);
  const update = current.update;
  current.update=async function(data,opts){if(failSubscriptionUpdate)throw Error("database update failed");return update.call(this,data,opts);};
  failSubscriptionUpdate=true;
  await assert.rejects(reconcile(paid,true),/database update failed/);
  assert.equal(rollbacks,1);
  assert.equal(records.get(paid.id).status,"failed");
  assert.equal(current.planId,"month");
  failSubscriptionUpdate=false;
  await reconcile(paid,true);
  assert.equal(current.planId,"year");
  assert.equal(current.id,"local_sub");
  assert.equal(current.userId,"learner");
  assert.equal(records.get(paid.id).status,"success");
  assert.equal(records.get(paid.id).planId,"year");
  assert.equal(records.get(paid.id).id,failedTransactionId);
  assert.equal(access(end+2).planType,"annual");
  await reconcile(paid,true);
  await reconcile(failed,false);
  assert.equal(records.size,1);
  assert.equal(records.get(paid.id).status,"success");
  const previousEnd=current.endDate.getTime();
  await reconcile({...paid,id:"in_stale"},true);
  assert.equal(records.size,1);
  assert.equal(current.endDate.getTime(),previousEnd);
  current.status="cancelled";
  const later=JSON.parse(JSON.stringify(paid));
  later.id="in_later";
  later.lines.data[0].period={start:end+31536000,end:end+63072000};
  await reconcile(later,true);
  assert.equal(current.status,"cancelled");
  assert.equal(records.size,1);
  assert.ok(commits>=5);

  // A first-delivery successful invoice must also supply a valid new UUID.
  Object.assign(current,initialSubscription);
  records.clear();
  const directPaid = {...paid,id:"in_direct_paid"};
  await reconcile(directPaid,true);
  const directId = records.get(directPaid.id).id;
  assert.notEqual(directId,failedTransactionId);
  assert.equal(records.get(directPaid.id).status,"success");
  assert.equal(current.planId,"year");
  await reconcile(directPaid,true);
  await reconcile({...directPaid,status:"open",amount_paid:0,amount_remaining:11250},false);
  assert.equal(records.size,1);
  assert.equal(records.get(directPaid.id).id,directId);
  assert.equal(records.get(directPaid.id).status,"success");
  assert.equal(createdIds.size,2);

  // Stripe's invoice total, not the catalogue price, is the payment evidence.
  Object.assign(current,initialSubscription);
  records.clear();
  const taxedPaid={...paid,id:"in_taxed",automatic_tax:{enabled:true,status:"complete"},amount_paid:12150,amount_due:12150};
  const taxedFailed={...taxedPaid,status:"open",amount_paid:0,amount_remaining:12150};
  await reconcile(taxedFailed,false);
  assert.equal(records.get(taxedPaid.id).amount,121.5);
  assert.equal(current.planId,"month");
  assert.equal(current.endDate.getTime(),end*1000);
  await reconcile(taxedPaid,true);
  assert.equal(records.get(taxedPaid.id).amount,121.5);
  assert.equal(records.get(taxedPaid.id).status,"success");
  assert.equal(current.planId,"year");
  assert.equal(access(end+2).planType,"annual");
});

test("scheduled cancellation preserves paid-through date, removes future phase and does not prorate", async () => {
  for (const trial of [false,true]) {
    const f=fixture("monthly",trial);
    await scheduleRecurringChange(f.gateway,f.input);
    assert.equal(await cancelWithRecurringSchedule(f.gateway,f.sub.id,f.input.accessEnd,false),true);
    const params=f.calls.at(-1)[1];
    assert.equal(params.end_behavior,"cancel");
    assert.equal(params.proration_behavior,"none");
    assert.equal(params.phases.length,1);
    assert.equal(params.phases[0].end_date,end);
    assert.equal(params.phases[0].items[0].price,f.currentPrice);
    assert.equal(params.phases[0].trial_end,trial?end:undefined);
    assert.equal(params.phases[0].default_payment_method,"pm_test");
  }
});
test("no attached schedule preserves legacy cancellation path; foreign or stale schedule fails closed",async()=>{
  const f=fixture();
  assert.equal(await cancelWithRecurringSchedule(f.gateway,f.sub.id,f.input.accessEnd,false),false);
  assert.equal(f.calls.length,0);
  await scheduleRecurringChange(f.gateway,f.input);
  const count=f.calls.length;
  f.behavior.foreign=true;
  await assert.rejects(cancelWithRecurringSchedule(f.gateway,f.sub.id,f.input.accessEnd,false),PlanChangeConflict);
  f.behavior.foreign=false;
  await assert.rejects(cancelWithRecurringSchedule(f.gateway,f.sub.id,new Date((end+100)*1000),false),PlanChangeConflict);
  assert.equal(f.calls.length,count);
});
test("scheduled cancellation recovers a confirmed timeout, rejects failed updates, and supports immediate cancellation",async()=>{
  const f=fixture();
  await scheduleRecurringChange(f.gateway,f.input);
  f.behavior.failUpdate=true;
  await assert.rejects(cancelWithRecurringSchedule(f.gateway,f.sub.id,f.input.accessEnd,false),/update failed/);
  f.behavior.failUpdate=false;
  f.behavior.timeoutAfterUpdate=true;
  assert.equal(await cancelWithRecurringSchedule(f.gateway,f.sub.id,f.input.accessEnd,false),true);
  const g=fixture();
  await scheduleRecurringChange(g.gateway,g.input);
  let cancelled=0;
  g.gateway.subscriptionSchedules.cancel=async(id,params)=>{
    assert.equal(id,"sub_sched_test");
    assert.deepEqual(params,{invoice_now:false,prorate:false});
    cancelled++;
  };
  assert.equal(await cancelWithRecurringSchedule(g.gateway,g.sub.id,g.input.accessEnd,true),true);
  assert.equal(cancelled,1);
});

test("billing mutations share a transaction-scoped lock, reject contention, and release after success or failure",async()=>{
  const held=new Set();
  const db={
    transaction:async work=>{const tx={keys:[]};try{return await work(tx);}finally{for(const key of tx.keys)held.delete(key);}},
    query:async(sql,opts)=>{assert.match(sql,/pg_try_advisory_xact_lock/);const key=opts.replacements.key;
      if(held.has(key))return [{locked:false}];held.add(key);opts.transaction.keys.push(key);return [{locked:true}];}
  };
  let release, entered;
  const gate=new Promise(r=>release=r), started=new Promise(r=>entered=r);
  const first=withRecurringBillingLock(db,"ABC",async tx=>{assert.equal(tx.keys.length,1);entered();await gate;return "scheduled";});
  await started;
  let ran=false;
  await assert.rejects(withRecurringBillingLock(db,"abc",async()=>{ran=true;}),PlanChangeConflict);
  assert.equal(ran,false);
  assert.equal(await withRecurringBillingLock(db,"other",async()=>42),42);
  release();assert.equal(await first,"scheduled");
  await assert.rejects(withRecurringBillingLock(db,"abc",async()=>{throw Error("gateway failed");}),/gateway failed/);
  assert.equal(await withRecurringBillingLock(db,"ABC",async()=>"cancelled"),"cancelled");
});

test("read-only options match recurring offers, trials and existing scheduled changes",async()=>{
  for(const source of ["monthly","annual"]){
    const f=fixture(source,true);
    const options=await readRecurringChangeOptions(f.gateway,f.input);
    assert.equal(options.eligible,true);
    assert.equal(options.offer.targetPlan,f.input.targetPlan);
    assert.equal(options.offer.amountDueToday,0);
    assert.equal(f.calls.length,0);
    await scheduleRecurringChange(f.gateway,f.input);
    const count=f.calls.length;
    const scheduled=await readRecurringChangeOptions(f.gateway,f.input);
    assert.equal(scheduled.eligible,false);
    assert.equal(scheduled.scheduled.targetPlan,f.input.targetPlan);
    assert.equal(f.calls.length,count);
  }
  for(const patch of [{status:"canceled"},{cancel_at_period_end:true},{status:"past_due"}]){
    const f=fixture();Object.assign(f.sub,patch);
    assert.equal((await readRecurringChangeOptions(f.gateway,f.input)).eligible,false);
    assert.equal(f.calls.length,0);
  }
  const f=fixture();await scheduleRecurringChange(f.gateway,f.input);
  f.behavior.foreign=true;
  assert.deepEqual(await readRecurringChangeOptions(f.gateway,f.input),{eligible:false,scheduled:null,offer:null,currentRecurringPrice:{plan:"monthly",amount:12.5,currency:"USD"}});
});

test("Stripe two-phase trial baseline is replaced in both directions and released on unchanged failed update",async()=>{
  for(const source of ["monthly","annual"]){
    const f=fixture(source,true);
    assert.equal(f.original.phases.length,2);
    await scheduleRecurringChange(f.gateway,f.input);
    const phases=f.calls[1][1].phases;
    assert.equal(phases[0].trial_end,end);
    assert.equal(phases[1].start_date,end);
    assert.equal(phases[1].items[0].price,f.targetPrice);
    const g=fixture(source,true);g.behavior.failUpdate=true;
    await assert.rejects(scheduleRecurringChange(g.gateway,g.input),/update failed/);
    assert.equal(g.sub.schedule,null);
    assert.equal(g.calls.at(-1)[0],"release");
  }
});
test("unexpected future phase or changed baseline is never overwritten or released",async()=>{
  const f=fixture("monthly",true);
  f.original.phases[1].items[0].price="price_other";
  await assert.rejects(scheduleRecurringChange(f.gateway,f.input),/reconciliation/);
  assert.deepEqual(f.calls.map(c=>c[0]),["create"]);
  const g=fixture("monthly",true);g.behavior.failUpdate=true;
  const retrieve=g.gateway.subscriptionSchedules.retrieve;
  g.gateway.subscriptionSchedules.retrieve=async()=>{const s=structuredClone(await retrieve());s.phases[1].end_date+=60;return s;};
  await assert.rejects(scheduleRecurringChange(g.gateway,g.input),/reconciliation/);
  assert.equal(g.calls.some(c=>c[0]==="release"),false);
});

function grandfathered(source="monthly", trial=false) {
  const f=fixture(source,trial);
  const legacy="price_legacy_"+source;
  Object.assign(f.sub.items.data[0].price,{id:legacy,active:false,unit_amount:source==="monthly"?999:6999});
  for(const phase of f.original.phases) phase.items[0].price=legacy;
  return {...f,legacy};
}
test("R4-001 verified legacy prices in both directions preserve exact old price until renewal, including trials",async()=>{
  for(const source of ["monthly","annual"]) for(const trial of [false,true]){
    const f=grandfathered(source,trial);
    const options=await readRecurringChangeOptions(f.gateway,f.input);
    assert.equal(options.eligible,true);
    assert.equal(options.offer.nextPaymentAmount,f.input.targetAmount);
    assert.equal(options.currentRecurringPrice.amount,source==="monthly"?9.99:69.99);
    assert.equal(f.calls.length,0);
    await scheduleRecurringChange(f.gateway,f.input);
    const [current,next]=f.calls[1][1].phases;
    assert.equal(current.items[0].price,f.legacy);
    assert.equal(current.end_date,end);
    assert.equal(current.trial_end,trial?end:undefined);
    assert.equal(next.items[0].price,f.targetPrice);
    assert.equal(next.start_date,end);
    assert.equal(next.proration_behavior,"none");
    assert.equal(next.trial_end,undefined);
    const scheduled=await readRecurringChangeOptions(f.gateway,f.input);
    assert.equal(scheduled.currentRecurringPrice.amount,source==="monthly"?9.99:69.99);
    assert.equal(scheduled.eligible,false);
    assert.equal(scheduled.scheduled.targetPlan,f.input.targetPlan);
    await cancelWithRecurringSchedule(f.gateway,f.sub.id,f.input.accessEnd,false);
    assert.equal(f.calls.at(-1)[1].phases[0].items[0].price,f.legacy);
  }
});
test("R4-001 unrelated products, nonstandard legacy prices and existing restrictions fail closed",async()=>{
  for(const mutate of [
    f=>f.sub.items.data[0].price.product="prod_unrelated",
    f=>f.sub.items.data[0].price.recurring.interval="year",
    f=>f.sub.items.data[0].price.recurring.interval_count=2,
    f=>f.sub.items.data[0].price.recurring.usage_type="metered",
    f=>f.sub.items.data[0].price.currency="eur",
    f=>f.sub.items.data[0].price.billing_scheme="tiered",
    f=>f.sub.items.data[0].price.unit_amount=null,
    f=>f.sub.items.data[0].quantity=2,
    f=>f.sub.cancel_at_period_end=true,
    f=>f.sub.items.data[0].current_period_end=end+1,
    f=>f.sub.discounts=["di_test"],
    f=>f.input.targetAmount=1
  ]){
    const f=grandfathered();mutate(f);
    assert.equal((await readRecurringChangeOptions(f.gateway,f.input)).eligible,false);
    await assert.rejects(scheduleRecurringChange(f.gateway,f.input),PlanChangeConflict);
    assert.equal(f.calls.length,0);
  }
});
test("R4-002 actual recurring price remains available for read-only cancelling subscriptions; mismatched billing data is not displayed",async()=>{
  const f=grandfathered();
  f.sub.cancel_at_period_end=true;
  const options=await readRecurringChangeOptions(f.gateway,f.input,false);
  assert.deepEqual(options,{eligible:false,scheduled:null,offer:null,currentRecurringPrice:{plan:"monthly",amount:9.99,currency:"USD"}});
  assert.equal(f.calls.length,0);
  f.sub.items.data[0].price.recurring.interval="year";
  assert.equal((await readRecurringChangeOptions(f.gateway,f.input,false)).currentRecurringPrice,null);
  const g=fixture("annual");
  assert.deepEqual((await readRecurringChangeOptions(g.gateway,g.input)).currentRecurringPrice,{plan:"annual",amount:112.5,currency:"USD"});
});

test("R4-001 automatic tax enabled and disabled survive current and legacy plan changes in both directions, trials and cancellation", async()=>{
  for(const enabled of [false,true]) for(const source of ["monthly","annual"]) for(const trial of [false,true]) for(const legacy of [false,true]){
    const f=legacy?grandfathered(source,trial):fixture(source,trial);
    const tax={enabled,liability:null,disabled_reason:null};
    f.sub.automatic_tax=tax;
    f.original.default_settings={automatic_tax:tax};
    if(legacy) for(const p of f.original.phases) p.automatic_tax=tax;
    const options=await readRecurringChangeOptions(f.gateway,f.input);
    assert.equal(options.eligible,true);
    assert.equal(options.offer.automaticTaxEnabled,enabled);
    assert.equal(options.offer.amountDueToday,0);
    assert.equal(f.calls.length,0);
    const result=await scheduleRecurringChange(f.gateway,f.input);
    assert.equal(result.automaticTaxEnabled,enabled);
    const [current,next]=f.calls[1][1].phases;
    assert.deepEqual(current.automatic_tax,{enabled});
    assert.deepEqual(next.automatic_tax,{enabled});
    assert.equal(current.items[0].price,legacy?f.legacy:f.currentPrice);
    assert.equal(current.end_date,end);
    assert.equal(current.trial_end,trial?end:undefined);
    assert.equal(next.items[0].price,f.targetPrice);
    assert.equal(next.start_date,end);
    assert.equal(next.trial_end,undefined);
    assert.equal(next.proration_behavior,"none");
    assert.equal((await readRecurringChangeOptions(f.gateway,f.input)).eligible,false);
    assert.equal(await cancelWithRecurringSchedule(f.gateway,f.sub.id,f.input.accessEnd,false),true);
    const cancel=f.calls.at(-1)[1];
    assert.deepEqual(cancel.phases[0].automatic_tax,{enabled});
    assert.equal(cancel.phases[0].items[0].price,legacy?f.legacy:f.currentPrice);
    assert.equal(cancel.phases[0].end_date,end);
    assert.equal(cancel.proration_behavior,"none");
  }
});
test("R4-001 tax liability is preserved and read-only fields are never sent",async()=>{
  for(const liability of [{type:"self",account:null},{type:"account",account:{id:"acct_test"}}]){
    const f=fixture();
    const tax={enabled:true,liability,disabled_reason:null};
    f.sub.automatic_tax=tax;
    f.original.default_settings={automatic_tax:tax};
    const expected={enabled:true,liability:liability.type==="self"?{type:"self"}:{type:"account",account:"acct_test"}};
    await scheduleRecurringChange(f.gateway,f.input);
    for(const phase of f.calls[1][1].phases) assert.deepEqual(phase.automatic_tax,expected);
    await cancelWithRecurringSchedule(f.gateway,f.sub.id,f.input.accessEnd,false);
    assert.deepEqual(f.calls.at(-1)[1].phases[0].automatic_tax,expected);
  }
});
test("R4-001 tax mismatch fails closed and tax-enabled subscriptions retain manual tax and discount safeguards",async()=>{
  const f=fixture();
  f.sub.automatic_tax={enabled:true};
  f.original.default_settings={automatic_tax:{enabled:false}};
  await assert.rejects(scheduleRecurringChange(f.gateway,f.input),PlanChangeConflict);
  assert.deepEqual(f.calls.map(c=>c[0]),["create","release"]);
  for(const patch of [{default_tax_rates:["txr_test"]},{discounts:["di_test"]},{automatic_tax:{enabled:true,liability:{type:"account"}}}]){
    const g=fixture();g.sub.automatic_tax={enabled:true};Object.assign(g.sub,patch);
    assert.equal((await readRecurringChangeOptions(g.gateway,g.input)).eligible,false);
    await assert.rejects(scheduleRecurringChange(g.gateway,g.input),PlanChangeConflict);
    assert.equal(g.calls.length,0);
  }
  const h=fixture();
  h.sub.automatic_tax={enabled:true};h.original.default_settings={automatic_tax:{enabled:true}};
  const update=h.gateway.subscriptionSchedules.update;
  h.gateway.subscriptionSchedules.update=async(id,params,opts)=>{
    const modified=structuredClone(params);modified.phases[1].automatic_tax={enabled:false};
    return update(id,modified,opts);
  };
  await assert.rejects(scheduleRecurringChange(h.gateway,h.input),/reconciliation/);
  assert.equal(h.calls.some(c=>c[0]==="release"),false);
});
test("R4-001 tax-enabled timeout recovery and cancellation preserve the confirmed tax setting",async()=>{
  const f=fixture();f.sub.automatic_tax={enabled:true};f.original.default_settings={automatic_tax:{enabled:true}};
  f.behavior.timeoutAfterUpdate=true;
  await scheduleRecurringChange(f.gateway,f.input);
  assert.equal(await cancelWithRecurringSchedule(f.gateway,f.sub.id,f.input.accessEnd,false),true);
  assert.equal(f.calls.some(c=>c[0]==="release"),false);
  const g=fixture();g.sub.automatic_tax={enabled:true};g.original.default_settings={automatic_tax:{enabled:true}};
  await scheduleRecurringChange(g.gateway,g.input);
  const update=g.gateway.subscriptionSchedules.update;
  g.gateway.subscriptionSchedules.update=async(id,params,opts)=>{
    const modified=structuredClone(params);modified.phases[0].automatic_tax={enabled:false};
    return update(id,modified,opts);
  };
  await assert.rejects(cancelWithRecurringSchedule(g.gateway,g.sub.id,g.input.accessEnd,false),/did not confirm/);
});
