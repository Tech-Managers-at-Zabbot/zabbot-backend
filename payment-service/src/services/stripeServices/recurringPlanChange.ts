import type Stripe from "stripe";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { QueryTypes, type Sequelize, type Transaction } from "sequelize";

export type RecurringPlan = "monthly" | "annual";
export const isRecurringPlan = (value: unknown): value is RecurringPlan =>
  value === "monthly" || value === "annual";
export const recurringPriceId = (plan: RecurringPlan) =>
  plan === "monthly" ? process.env.MONTHLY_SUBSCRIPTION_PRICE_ID : process.env.ANNUAL_SUBSCRIPTION_PRICE_ID;
const idOf = (value: any): string | undefined => typeof value === "string" ? value : value?.id;
export class PlanChangeConflict extends Error {}

type AutomaticTax = NonNullable<Stripe.SubscriptionScheduleUpdateParams.Phase["automatic_tax"]>;
type TaxSnapshot = { enabled: boolean; liability?: { type: "self" | "account"; account?: string | Stripe.Account | null } | null };

// Copy only writable tax settings, not disabled_reason or expanded account objects.
function automaticTaxSettings(value?: TaxSnapshot | null): AutomaticTax {
  const enabled = value?.enabled === true;
  const liability = value?.liability;
  if (!liability) return { enabled };
  if (liability.type === "self") return { enabled, liability: { type: "self" } };
  const account = idOf(liability.account);
  if (liability.type === "account" && account) return { enabled, liability: { type: "account", account } };
  throw new PlanChangeConflict("Automatic tax liability could not be verified.");
}

function phaseTaxMatches(schedule: Stripe.SubscriptionSchedule, phase: Stripe.SubscriptionSchedule.Phase, expected: AutomaticTax): boolean {
  try {
    return isDeepStrictEqual(automaticTaxSettings(phase.automatic_tax ?? schedule.default_settings?.automatic_tax), expected);
  } catch {
    return false;
  }
}

interface ScheduleInput {
  subscriptionId: string;
  currentPlan: RecurringPlan;
  targetPlan: RecurringPlan;
  targetAmount: number;
  currency: string;
  currentCurrency?: string;
  accessEnd: Date;
  now?: number;
}

// Read the contracted recurring price, never the current catalogue amount.
// A missing or non-standard price is not a verified billing amount.
export function currentRecurringPrice(subscription: Stripe.Subscription, plan: RecurringPlan, currency: string) {
  const item = subscription.items.data[0];
  const price = item?.price;
  if (subscription.items.data.length !== 1 || item?.quantity !== 1 ||
      !price || price.type !== "recurring" || price.billing_scheme !== "per_unit" ||
      price.recurring?.interval !== (plan === "monthly" ? "month" : "year") ||
      price.recurring.interval_count !== 1 || price.recurring.usage_type !== "licensed" ||
      price.currency.toUpperCase() !== currency.toUpperCase() ||
      typeof price.unit_amount !== "number" || !Number.isSafeInteger(price.unit_amount) || price.unit_amount < 0) {
    return null;
  }
  return { plan, amount: price.unit_amount / 100, currency: price.currency.toUpperCase() };
}

// Stripe is the scheduling authority. Do not create another subscription,
// cancel the current subscription, or mutate local entitlement on scheduling.
async function verifyRecurringChange(gateway: Stripe, input: ScheduleInput, existing?: Stripe.Subscription) {
  const now = input.now ?? Math.floor(Date.now() / 1000);
  const configuredCurrentPrice = recurringPriceId(input.currentPlan);
  const targetPrice = recurringPriceId(input.targetPlan);
  const end = Math.floor(new Date(input.accessEnd).getTime() / 1000);
  if (!configuredCurrentPrice || !targetPrice || configuredCurrentPrice === targetPrice ||
      input.currentPlan === input.targetPlan || !Number.isFinite(end) || end <= now + 60) {
    throw new PlanChangeConflict("Plan change is unavailable for this billing period.");
  }
  const subscription = existing ?? await gateway.subscriptions.retrieve(input.subscriptionId);
  const item = subscription.items.data[0];
  const currentPrice = item?.price.id;
  if (!["active", "trialing"].includes(subscription.status) ||
      subscription.schedule || subscription.cancel_at_period_end || subscription.cancel_at ||
      subscription.collection_method !== "charge_automatically" || subscription.pending_update ||
      subscription.pause_collection || subscription.items.data.length !== 1 ||
      !currentPrice || currentPrice === targetPrice || item.quantity !== 1 ||
      item.current_period_end !== end ||
      (subscription.status === "trialing" && subscription.trial_end !== end)) {
    throw new PlanChangeConflict("Current Stripe subscription is not eligible for a scheduled plan change.");
  }
  // The existing checkout sells a single standard price. Do not silently
  // rewrite customized subscriptions with discounts, tax rates or add-ons.
  if (subscription.pending_invoice_item_interval || subscription.default_source || subscription.on_behalf_of ||
      subscription.discounts?.length || subscription.default_tax_rates?.length ||
      item.discounts?.length || item.tax_rates?.length ||
      subscription.application_fee_percent || subscription.transfer_data) {
    throw new PlanChangeConflict("Customized subscriptions require billing support for a plan change.");
  }
  // A grandfathered price is valid only for the same Stripe product as
  // the configured source plan, with the same recurring interval/currency.
  // Do not require an old price to be active for new purchases.
  if (currentPrice !== configuredCurrentPrice) {
    const configured = await gateway.prices.retrieve(configuredCurrentPrice);
    const sourceProduct = idOf(configured.product);
    if (!sourceProduct || idOf(item.price.product) !== sourceProduct ||
        !currentRecurringPrice(subscription, input.currentPlan, input.currentCurrency ?? input.currency)) {
      throw new PlanChangeConflict("Current Stripe subscription price is not a verified source plan.");
    }
  }
  const price = await gateway.prices.retrieve(targetPrice);
  const interval: "month" | "year" = input.targetPlan === "monthly" ? "month" : "year";
  if (!price.active || price.type !== "recurring" || price.recurring?.interval !== interval ||
      price.recurring.interval_count !== 1 || price.currency.toUpperCase() !== input.currency.toUpperCase() ||
      price.unit_amount !== Math.round(input.targetAmount * 100)) {
    throw new PlanChangeConflict("The new plan price could not be verified.");
  }

  return { subscription, currentPrice, targetPrice, end, interval, automaticTax: automaticTaxSettings(subscription.automatic_tax) };
}

export async function readRecurringChangeOptions(gateway: Stripe, input: ScheduleInput, allowChange = true) {
  const subscription = await gateway.subscriptions.retrieve(input.subscriptionId);
  const recurringPrice = currentRecurringPrice(subscription, input.currentPlan, input.currentCurrency ?? input.currency);
  const unavailable = { eligible: false, scheduled: null, offer: null, currentRecurringPrice: recurringPrice };
  if (!allowChange) return unavailable;
  const scheduleId = idOf(subscription.schedule);
  if (scheduleId) {
    const schedule = await gateway.subscriptionSchedules.retrieve(scheduleId);
    const metadata = schedule.metadata;
    const effective = Number(metadata?.zabbotEffectiveAt);
    const now = input.now ?? Math.floor(Date.now() / 1000);
    const phase = schedule.phases.find(p => p.start_date === effective);
    if (schedule.status === "active" && idOf(schedule.subscription) === subscription.id &&
        metadata?.zabbotRecurringChange === "v1" && metadata.zabbotScheduleId === scheduleId &&
        metadata.zabbotTargetPlan === input.targetPlan && Number.isSafeInteger(effective) &&
        effective > now && effective === Math.floor(new Date(input.accessEnd).getTime()/1000) &&
        phase?.items.length === 1 && idOf(phase.items[0].price) === recurringPriceId(input.targetPlan) &&
        schedule.end_behavior !== "cancel") {
      return { ...unavailable, scheduled: { scheduleId, targetPlan: input.targetPlan,
        effectiveAt: new Date(effective*1000).toISOString() } };
    }
    return unavailable;
  }
  try {
    const { end, automaticTax } = await verifyRecurringChange(gateway, input, subscription);
    return { eligible: true, scheduled: null, currentRecurringPrice: recurringPrice, offer: {
      currentPlan: input.currentPlan, targetPlan: input.targetPlan,
      effectiveAt: new Date(end*1000).toISOString(), firstPaymentAt: new Date(end*1000).toISOString(),
      amountDueToday: 0, nextPaymentAmount: input.targetAmount, currency: input.currency,
      automaticTaxEnabled: automaticTax.enabled,
    } };
  } catch (error) {
    if (error instanceof PlanChangeConflict) return unavailable;
    throw error;
  }
}

// Stripe can create a trial phase followed by a default same-price renewal
// phase when converting an existing trialing subscription into a schedule.
// Accept only that exact baseline shape, never an unrelated future change.
function initialSchedulePhase(
  schedule: Stripe.SubscriptionSchedule, subscription: Stripe.Subscription,
  currentPrice: string, end: number,
): Stripe.SubscriptionSchedule.Phase | undefined {
  const [phase, renewal] = schedule.phases;
  const trialing = subscription.status === "trialing";
  const samePrice = (p: Stripe.SubscriptionSchedule.Phase) =>
    p.items.length === 1 && idOf(p.items[0].price) === currentPrice && p.items[0].quantity === 1;
  if (schedule.status !== "active" || idOf(schedule.subscription) !== subscription.id ||
      schedule.end_behavior !== "release" || Object.keys(schedule.metadata ?? {}).length !== 0 ||
      !phase || !schedule.current_phase || phase.start_date !== schedule.current_phase.start_date ||
      phase.end_date !== end || schedule.current_phase.end_date !== end || phase.start_date >= end ||
      !samePrice(phase) || (trialing ? phase.trial_end !== end : phase.trial_end != null)) {
    return undefined;
  }
  if (schedule.phases.length === 1) return phase;
  if (trialing && schedule.phases.length === 2 && renewal.start_date === end &&
      renewal.end_date > end && renewal.trial_end == null && samePrice(renewal)) {
    return phase;
  }
  return undefined;
}

export async function scheduleRecurringChange(gateway: Stripe, input: ScheduleInput) {
  const { subscription, currentPrice, targetPrice, end, interval, automaticTax } = await verifyRecurringChange(gateway, input);
  // Stripe permits only one attached schedule per subscription. Use a unique
  // idempotency key per operation (not per billing period: a released schedule
  // must not be reused). SDK retries reuse that key.
  const operation = randomUUID();
  const schedule = await gateway.subscriptionSchedules.create(
    { from_subscription: subscription.id },
    { idempotencyKey: "zabbot-plan-create-" + operation, maxNetworkRetries: 2 },
  );
  const metadata = {
    zabbotRecurringChange: "v1",
    zabbotTargetPlan: input.targetPlan,
    zabbotEffectiveAt: String(end),
    zabbotScheduleId: schedule.id,
  };
  const confirmed = (value: Stripe.SubscriptionSchedule) =>
    value.status === "active" && idOf(value.subscription) === subscription.id &&
    value.metadata?.zabbotScheduleId === schedule.id &&
    value.metadata?.zabbotRecurringChange === "v1" &&
    value.metadata?.zabbotTargetPlan === input.targetPlan &&
    value.metadata?.zabbotEffectiveAt === String(end) &&
    value.phases.some(p => p.start_date === end && p.items.length === 1 && idOf(p.items[0].price) === targetPrice && phaseTaxMatches(value, p, automaticTax)) &&
    value.phases.some(p => p.end_date === end && p.items.length === 1 && idOf(p.items[0].price) === currentPrice && phaseTaxMatches(value, p, automaticTax));
  try {
    const phase = initialSchedulePhase(schedule, subscription, currentPrice, end);
    if (!phase || !schedule.phases.every(p => phaseTaxMatches(schedule, p, automaticTax))) {
      throw new PlanChangeConflict("Stripe billing dates or tax settings changed; retry after refreshing the subscription.");
    }
    const current: Stripe.SubscriptionScheduleUpdateParams.Phase = {
      start_date: phase.start_date,
      end_date: end,
      items: [{ price: currentPrice, quantity: 1 }],
      automatic_tax: automaticTax,
      proration_behavior: "none",
      ...(subscription.status === "trialing" && subscription.trial_end ? { trial_end: subscription.trial_end } : {}),
      ...(idOf(phase.default_payment_method ?? subscription.default_payment_method) ? { default_payment_method: idOf(phase.default_payment_method ?? subscription.default_payment_method)! } : {}),
      collection_method: "charge_automatically",
      ...(phase.metadata ? { metadata: phase.metadata } : {}),
    };
    const next: Stripe.SubscriptionScheduleUpdateParams.Phase = {
      start_date: end,
      duration: { interval, interval_count: 1 },
      items: [{ price: targetPrice, quantity: 1 }],
      automatic_tax: automaticTax,
      billing_cycle_anchor: "phase_start",
      collection_method: "charge_automatically",
      ...(idOf(phase.default_payment_method ?? subscription.default_payment_method) ? { default_payment_method: idOf(phase.default_payment_method ?? subscription.default_payment_method)! } : {}),
      proration_behavior: "none",
      metadata,
    };
    const updated = await gateway.subscriptionSchedules.update(schedule.id, {
      end_behavior: "release",
      proration_behavior: "none",
      metadata,
      phases: [current, next],
    }, { idempotencyKey: "zabbot-plan-update-" + operation, maxNetworkRetries: 2 });
    if (!confirmed(updated)) throw new Error("Stripe did not confirm the requested schedule.");
  } catch (error) {
    // An API timeout can occur after Stripe applied the update. Read back
    // before attempting cleanup; never cancel the underlying subscription.
    const actual = await gateway.subscriptionSchedules.retrieve(schedule.id);
    if (!confirmed(actual)) {
      // Release only the exact unchanged baseline created by this operation.
      // This also covers Stripe's two-phase trial baseline. Never release a
      // schedule whose dates, phases, metadata or settings have changed.
      if (actual.id === schedule.id &&
          initialSchedulePhase(schedule, subscription, currentPrice, end) &&
          initialSchedulePhase(actual, subscription, currentPrice, end) &&
          isDeepStrictEqual(actual.phases, schedule.phases) &&
          isDeepStrictEqual(actual.current_phase, schedule.current_phase) &&
          isDeepStrictEqual(actual.metadata, schedule.metadata) &&
          isDeepStrictEqual(actual.default_settings, schedule.default_settings)) {
        await gateway.subscriptionSchedules.release(schedule.id, {}, { idempotencyKey: "zabbot-plan-release-" + operation, maxNetworkRetries: 2 });
      } else {
        throw new Error("Plan change outcome needs billing reconciliation; do not retry checkout.");
      }
      throw error;
    }
  }
  return { scheduleId: schedule.id, currentPlan: input.currentPlan, targetPlan: input.targetPlan,
    effectiveAt: new Date(end * 1000).toISOString(), firstPaymentAt: new Date(end * 1000).toISOString(),
    amountDueToday: 0, nextPaymentAmount: input.targetAmount, currency: input.currency,
    automaticTaxEnabled: automaticTax.enabled };
}

// Use the immutable subscription metadata snapshot and billed line, not the
// subscription's current price (which can differ when a webhook is replayed).
export function invoiceRecurringPrice(invoice: any): string | undefined {
  const line = invoice.lines?.data?.[0];
  return idOf(line?.pricing?.price_details?.price ?? line?.price);
}

export function scheduledInvoicePlan(invoice: any): { plan: RecurringPlan; start: number; end: number; scheduleId: string } | null {
  const metadata = invoice.parent?.subscription_details?.metadata ?? invoice.subscription_details?.metadata;
  if (metadata?.zabbotRecurringChange !== "v1") return null;
  const plan = metadata.zabbotTargetPlan;
  const effective = Number(metadata.zabbotEffectiveAt);
  const scheduleId = metadata.zabbotScheduleId;
  const lines = invoice.lines?.data ?? [];
  const line = lines[0];
  const price = invoiceRecurringPrice(invoice);
  const start = Number(line?.period?.start), end = Number(line?.period?.end);
  if (!isRecurringPlan(plan) || !recurringPriceId(plan) || price !== recurringPriceId(plan) ||
      typeof scheduleId !== "string" || !scheduleId.startsWith("sub_sched_") ||
      !Number.isSafeInteger(effective) || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
      start < effective || end <= start || lines.length !== 1 || invoice.lines?.has_more ||
      line?.proration || line?.parent?.subscription_item_details?.proration) {
    throw new Error("Scheduled plan invoice does not match its verified billing phase.");
  }
  return { plan, start, end, scheduleId };
}


// Existing cancellation remains available even while a Zabbot plan change is
// scheduled. Cancel the future phase and end the current one at its original
// boundary in one Stripe update; do not release and then risk a failed cancel.
export async function cancelWithRecurringSchedule(
  gateway: Stripe, subscriptionId: string, accessEnd: Date | undefined,
  immediately: boolean,
): Promise<boolean> {
  const subscription = await gateway.subscriptions.retrieve(subscriptionId);
  const scheduleId = idOf(subscription.schedule);
  if (!scheduleId) return false;
  const schedule = await gateway.subscriptionSchedules.retrieve(scheduleId);
  if (schedule.metadata?.zabbotRecurringChange !== "v1" ||
      schedule.metadata?.zabbotScheduleId !== scheduleId ||
      idOf(schedule.subscription) !== subscriptionId || schedule.status !== "active") {
    throw new PlanChangeConflict("This Stripe schedule requires billing support for cancellation.");
  }
  if (immediately) {
    await gateway.subscriptionSchedules.cancel(scheduleId, { invoice_now: false, prorate: false });
    return true;
  }
  const end = Math.floor(new Date(accessEnd ?? 0).getTime() / 1000);
  const phase = schedule.phases.find(p => p.start_date === schedule.current_phase?.start_date);
  const price = idOf(phase?.items[0]?.price);
  if (!phase || !price || phase.items.length !== 1 || phase.items[0].quantity !== 1 ||
      phase.end_date !== end || schedule.current_phase?.end_date !== end ||
      end <= Math.floor(Date.now()/1000)) {
    throw new PlanChangeConflict("Billing period changed; refresh billing details before cancelling.");
  }
  const paymentMethod = idOf(phase.default_payment_method ?? subscription.default_payment_method);
  const automaticTax = automaticTaxSettings(subscription.automatic_tax);
  const params: Stripe.SubscriptionScheduleUpdateParams = {
    end_behavior: "cancel",
    proration_behavior: "none",
    phases: [{
      start_date: phase.start_date, end_date: end,
      items: [{ price, quantity: 1 }], automatic_tax: automaticTax, proration_behavior: "none",
      collection_method: "charge_automatically",
      ...(paymentMethod ? {default_payment_method: paymentMethod} : {}),
      ...(subscription.status === "trialing" && subscription.trial_end ? {trial_end: subscription.trial_end} : {}),
      ...(phase.metadata ? {metadata: phase.metadata} : {}),
    }],
  };
  const confirmed = (value: Stripe.SubscriptionSchedule) =>
    value.end_behavior === "cancel" && value.current_phase?.end_date === end &&
    !value.phases.some(p => p.start_date >= end) &&
    value.phases.some(p => p.end_date === end && phaseTaxMatches(value, p, automaticTax));
  let updated: Stripe.SubscriptionSchedule;
  try {
    updated = await gateway.subscriptionSchedules.update(scheduleId, params);
  } catch (error) {
    updated = await gateway.subscriptionSchedules.retrieve(scheduleId);
    if (!confirmed(updated)) throw error;
  }
  if (!confirmed(updated)) throw new Error("Stripe did not confirm cancellation of the scheduled renewal.");
  return true;
}


// A transaction-scoped PostgreSQL advisory lock serializes both authenticated
// billing mutations across service instances. Reject a competing request rather
// than waiting while a gateway request is in flight. No schema changes needed.
export async function withRecurringBillingLock<T>(
  db: Sequelize, subscriptionId: string, work: (transaction: Transaction) => Promise<T>,
): Promise<T> {
  return db.transaction(async transaction => {
    const rows = await db.query<{locked: boolean}>(
      "SELECT pg_try_advisory_xact_lock(hashtextextended(:key, 0)) AS locked",
      { replacements: { key: "zabbot-recurring-billing:" + subscriptionId.toLowerCase() },
        type: QueryTypes.SELECT, transaction },
    );
    if (rows[0]?.locked !== true) {
      throw new PlanChangeConflict("Another billing change is in progress. Refresh billing details before retrying.");
    }
    return work(transaction);
  });
}
