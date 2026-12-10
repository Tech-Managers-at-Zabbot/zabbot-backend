import { v4 } from "uuid";
import { users_service_db } from "../../../../config/databases";
import UserSubscription, { SubscriptionStatus } from "../../../../shared/entities/payment-service-entities/subscriptions/userSubscriptions";
import SubscriptionPlan from "../../../../shared/entities/payment-service-entities/subscriptions/subscriptions";
import Transactions, { PaymentGateway, TransactionStatus, TransactionType } from "../../../../shared/entities/payment-service-entities/transactions/transactions";
import { scheduledInvoicePlan, isRecurringPlan } from "./recurringPlanChange";

/**
 * Reconcile only invoices carrying the recurring-change phase metadata.
 * Both the payment evidence and the subscription period/plan are committed
 * together. The existing subscription row and learner identity are retained.
 */
export async function reconcileRecurringChangeInvoice(invoice: any, paid: boolean): Promise<boolean> {
  const phase = scheduledInvoicePlan(invoice);
  if (!phase) return false;
  const subscriptionId = invoice.subscription ??
    invoice.parent?.subscription_details?.subscription ??
    invoice.lines?.data?.[0]?.parent?.subscription_item_details?.subscription;
  if (typeof subscriptionId !== "string" || !subscriptionId.startsWith("sub_") ||
      typeof invoice.id !== "string" || !invoice.id.startsWith("in_") ||
      typeof invoice.currency !== "string" ||
      !Number.isSafeInteger(paid ? invoice.amount_paid : invoice.amount_due) ||
      (paid ? invoice.amount_paid : invoice.amount_due) < 0 ||
      (paid && (invoice.status !== "paid" || invoice.amount_remaining !== 0))) {
    throw new Error("Invalid recurring plan change invoice.");
  }

  await users_service_db.transaction(async dbTransaction => {
    // Serialize all scheduled invoice deliveries for this Stripe subscription.
    const current = await UserSubscription.findOne({
      where: { gatewaySubscriptionId: subscriptionId },
      transaction: dbTransaction, lock: dbTransaction.LOCK.UPDATE,
    });
    if (!current) throw new Error("Scheduled subscription not found.");
    const existing = await Transactions.findOne({
      where: { gatewayTransactionId: invoice.id },
      transaction: dbTransaction, lock: dbTransaction.LOCK.UPDATE,
    });
    if (existing && (existing.userId !== current.userId ||
        existing.paymentGateway !== PaymentGateway.STRIPE ||
        existing.gatewaySubscriptionId !== subscriptionId)) {
      throw new Error("Scheduled invoice ownership mismatch.");
    }
    if (existing && [TransactionStatus.SUCCESS, TransactionStatus.REFUNDED,
        TransactionStatus.CANCELLED].includes(existing.status)) return;

    if (![SubscriptionStatus.ACTIVE, SubscriptionStatus.FAILED].includes(current.status)) return;
    const currentPlan = await SubscriptionPlan.findByPk(current.planId, { transaction: dbTransaction });
    const target = await SubscriptionPlan.findOne({ where: { planType: phase.plan }, transaction: dbTransaction });
    if (!currentPlan || !isRecurringPlan(currentPlan.planType) || !target ||
        target.currency.toUpperCase() !== invoice.currency.toUpperCase()) {
      throw new Error("Scheduled recurring plan could not be verified.");
    }
    const start = new Date(phase.start * 1000);
    const end = new Date(phase.end * 1000);
    const previousEnd = new Date(current.endDate ?? 0).getTime();
    if (!Number.isFinite(previousEnd) || previousEnd <= 0) throw new Error("Current billing period is missing.");
    // A delayed invoice must never roll back a newer paid period or plan.
    if (end.getTime() <= previousEnd) return;
    // Do not apply a future phase before the existing paid-through boundary.
    if (start.getTime() < previousEnd - 1000) throw new Error("Scheduled invoice overlaps the current period.");

    const paidAtUnix = invoice.status_transitions?.paid_at ?? invoice.status_updated_at;
    if (paid && (!Number.isSafeInteger(paidAtUnix) || paidAtUnix <= 0)) {
      throw new Error("Scheduled invoice is missing its payment timestamp.");
    }
    const data = {
      userId: current.userId,
      paymentGateway: PaymentGateway.STRIPE,
      gatewayTransactionId: invoice.id,
      gatewayCustomerId: typeof invoice.customer === "string" ? invoice.customer : invoice.customer?.id,
      gatewaySubscriptionId: subscriptionId,
      transactionType: TransactionType.RENEWAL,
      amount: (paid ? invoice.amount_paid : invoice.amount_due) / 100,
      currency: invoice.currency.toUpperCase(),
      status: paid ? TransactionStatus.SUCCESS : TransactionStatus.FAILED,
      planType: target.planType as unknown as import("../../../../shared/entities/payment-service-entities/transactions/transactions").PlanType,
      planId: target.id,
      paymentMethod: "card",
      ...(paid ? { paidAt: new Date(paidAtUnix * 1000) } : { failedAt: new Date() }),
      description: paid ? phase.plan + " subscription renewal" : "Failed " + phase.plan + " renewal payment",
      metadata: {
        stripeInvoiceId: invoice.id,
        stripeSubscriptionId: subscriptionId,
        stripePaymentIntentId: invoice.payment_intent,
        stripePeriodEnd: end.toISOString(),
        stripeScheduleId: phase.scheduleId,
        billingReason: invoice.billing_reason,
        invoiceUrl: invoice.hosted_invoice_url,
        recurringPlanChange: true,
      },
    };
    if (existing) await existing.update(data, { transaction: dbTransaction });
    else await Transactions.create({ ...data, id: v4() }, { transaction: dbTransaction });

    // A failed attempt does not advance the plan or access date. Keep the
    // existing subscription reserved for Stripe's retry; the entitlement
    // policy already denies access after the last verified paid-through date.
    if (paid) await current.update({
      planId: target.id, status: SubscriptionStatus.ACTIVE,
      endDate: end, renewalDate: end, trialEndsAt: null,
    } as any, { transaction: dbTransaction });
  });
  return true;
}
