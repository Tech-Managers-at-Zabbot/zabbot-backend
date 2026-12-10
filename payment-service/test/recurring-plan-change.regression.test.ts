// @ts-nocheck
import assert from "node:assert/strict";
import { test } from "node:test";
import { scheduleRecurringChange, scheduledInvoicePlan, PlanChangeConflict } from "../src/services/stripeServices/recurringPlanChange";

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
    trial_end:trial ? end : null, items:{data:[{price:{id:currentPrice},quantity:1,current_period_end:end}]} };
  const original = {id:"sub_sched_test",status:"active",subscription:sub.id,metadata:{},
    current_phase:{start_date:now-86400,end_date:end},
    phases:[{start_date:now-86400,end_date:end,items:[{price:currentPrice,quantity:1}]}]};
  let actual = original;
  const calls = [];
  const behavior = { failUpdate:false, timeoutAfterUpdate:false, failCreate:false, foreign:false };
  const gateway = {
    subscriptions:{retrieve:async()=>({...sub})},
    prices:{retrieve:async(id)=>({id,active:true,type:"recurring",currency:"usd",unit_amount:amount*100,
      recurring:{interval:target==="monthly"?"month":"year",interval_count:1}})},
    subscriptionSchedules:{
      create:async(params,opts)=>{calls.push(["create",params,opts]); if(behavior.failCreate||sub.schedule)throw Error("create failed");sub.schedule=original.id;return original;},
      update:async(id,params,opts)=>{calls.push(["update",params,opts]);if(behavior.failUpdate)throw Error("update failed");actual={...original,...params};if(behavior.timeoutAfterUpdate)throw Error("timeout");return actual;},
      retrieve:async()=>behavior.foreign?{...actual,subscription:"sub_other"}:actual,
      release:async(id,params,opts)=>{calls.push(["release",id,opts]);sub.schedule=null;return {...actual,status:"released"};}
    }
  };
  const input = {subscriptionId:sub.id,currentPlan:source,targetPlan:target,targetAmount:amount,currency:"USD",accessEnd:new Date(end*1000),now};
  return {gateway,input,sub,calls,behavior,targetPrice,currentPrice};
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
