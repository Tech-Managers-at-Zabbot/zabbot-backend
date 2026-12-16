import { ensureLeaderboardRow } from "../../../../shared/leaderboard/ensureLeaderboardRow";
import { helperFunctions } from "../../utilities/index";
import usersRepositories from "../../repositories/paymentRepositories/payment.repositories";
import {
  responseUtilities,
  errorUtilities,
} from "../../../../shared/utilities";
import { StatusCodes } from "../../../../shared/statusCodes/statusCodes.responses";
import { StripeResponses } from "../../responses/stripe.responses";
import { PaymentOptions } from "../../types/payment.types";
import { stripe } from "../../config/stripe.config";
import config from "../../../../config/config";
import {
  PaymentGateway,
  TransactionStatus,
  TransactionType,
} from "../../../../shared/entities/payment-service-entities/transactions/transactions";
import { SubscriptionStatus } from "../../../../shared/entities/payment-service-entities/subscriptions/userSubscriptions";
import Stripe from "stripe";
import { Op } from "sequelize";
import { v4 } from "uuid";
import { queueAdminAlert } from "../../../../shared/admin-alerts/outbox";
import transactionsRepositories from "../../repositories/transationRepositories/transaction.repositories";
import { userSubscriptionService } from "../index";
import userSubscriptionRepositories from "../../repositories/userSubscirptionRepositories/userSubscription.repositories";
import subscriptionPlanRepositories from "../../repositories/subscriptionRepositories/subscription.repositories";

import { isRecurringPlan, scheduleRecurringChange, PlanChangeConflict, scheduledInvoicePlan, cancelWithRecurringSchedule, withRecurringBillingLock, readRecurringChangeOptions } from "./recurringPlanChange";

const TRIAL_PERIOD_DAYS = 7;

const getPlanChangeOptions = errorUtilities.withServiceErrorHandling(async (userId: string) => {
  const unavailable = { eligible: false, scheduled: null, offer: null, subscriptionId: null, currentRecurringPrice: null };
  const current = await userSubscriptionRepositories.getCurrentForBilling(userId);
  if (!current || (current.status !== SubscriptionStatus.ACTIVE && current.status !== SubscriptionStatus.CANCELLING) ||
      !current.gatewaySubscriptionId?.startsWith("sub_") || !current.endDate) {
    return responseUtilities.handleServicesResponse(StatusCodes.OK, "Plan change options", unavailable);
  }
  const source = await subscriptionPlanRepositories.getOne({ id: current.planId });
  if (!source || !isRecurringPlan(source.planType)) {
    return responseUtilities.handleServicesResponse(StatusCodes.OK, "Plan change options", unavailable);
  }
  const targetPlan = source.planType === "monthly" ? "annual" : "monthly";
  const target = await subscriptionPlanRepositories.getOne({ planType: targetPlan });
  const options = await readRecurringChangeOptions(stripe, {
    subscriptionId: current.gatewaySubscriptionId, currentPlan: source.planType, targetPlan,
    targetAmount: target ? Number(target.price) : 0, currency: target?.currency ?? source.currency,
    currentCurrency: source.currency, accessEnd: current.endDate,
  }, current.status === SubscriptionStatus.ACTIVE && !!target);
  return responseUtilities.handleServicesResponse(StatusCodes.OK, "Plan change options", {
    ...options, subscriptionId: current.id,
  });
});

const scheduleUserPlanChange = errorUtilities.withServiceErrorHandling(
  async (userId: string, subscriptionId: string, targetPlan: string) => {
    if (!isRecurringPlan(targetPlan)) {
      throw errorUtilities.createError("Only Monthly and Annual plan changes are supported.", StatusCodes.BadRequest);
    }
    try {
      const { users_service_db } = await import("../../../../config/databases");
      return await withRecurringBillingLock(users_service_db, subscriptionId, async transaction => {
    const current = await userSubscriptionRepositories.getOne({
      id: subscriptionId, userId, status: SubscriptionStatus.ACTIVE,
    }, null, undefined, transaction);
    if (!current || !current.gatewaySubscriptionId?.startsWith("sub_") || !current.endDate) {
      throw errorUtilities.createError("Eligible active recurring subscription not found.", StatusCodes.NotFound);
    }
    const source = await subscriptionPlanRepositories.getOne({ id: current.planId }, null, undefined, transaction);
    const target = await subscriptionPlanRepositories.getOne({ planType: targetPlan }, null, undefined, transaction);
    if (!source || !target || !isRecurringPlan(source.planType) || source.planType === targetPlan) {
      throw errorUtilities.createError("Requested recurring plan change is not available.", StatusCodes.Conflict);
    }
    try {
      const result = await scheduleRecurringChange(stripe, {
        subscriptionId: current.gatewaySubscriptionId,
        currentPlan: source.planType,
        targetPlan,
        targetAmount: Number(target.price),
        currency: target.currency,
        currentCurrency: source.currency,
        accessEnd: current.endDate,
      });
      return responseUtilities.handleServicesResponse(StatusCodes.OK, "Plan change scheduled successfully", result);
    } catch (error) {
      if (error instanceof PlanChangeConflict) {
        throw errorUtilities.createError(error.message, StatusCodes.Conflict);
      }
      console.error("Recurring plan change scheduling failed", current.id, error);
      throw errorUtilities.createError("Plan change could not be confirmed. Refresh billing details before retrying.", StatusCodes.InternalServerError);
    }
      });
    } catch (error) {
      if (error instanceof PlanChangeConflict) {
        throw errorUtilities.createError(error.message, StatusCodes.Conflict);
      }
      throw error;
    }
  },
);

const createPaymentMethodUpdateSession = errorUtilities.withServiceErrorHandling(
  async (userId: string) => {
    const current = await userSubscriptionRepositories.getCurrentForBilling(userId);
    if (!current || !current.gatewaySubscriptionId?.startsWith("sub_") ||
        !current.endDate || new Date(current.endDate) <= new Date()) {
      throw errorUtilities.createError("Eligible recurring subscription not found.", StatusCodes.NotFound);
    }
    const plan = await subscriptionPlanRepositories.getOne({ id: current.planId });
    if (!plan || !isRecurringPlan(plan.planType)) {
      throw errorUtilities.createError("Eligible recurring subscription not found.", StatusCodes.NotFound);
    }
    const subscription = await stripe.subscriptions.retrieve(current.gatewaySubscriptionId);
    const customerId = typeof subscription.customer === "string" ? subscription.customer : subscription.customer.id;
    const ownership = await transactionsRepositories.getOne({
      userId, paymentGateway: PaymentGateway.STRIPE,
      gatewaySubscriptionId: subscription.id, gatewayCustomerId: customerId,
      status: { [Op.in]: [TransactionStatus.SUCCESS, TransactionStatus.TRIALING] },
    });
    const user = await usersRepositories.getOne({ id: userId });
    if (!user || !ownership || !customerId.startsWith("cus_") ||
        (user.stripeCustomerId && user.stripeCustomerId !== customerId) ||
        !["active", "trialing"].includes(subscription.status)) {
      throw errorUtilities.createError("Subscription ownership or eligibility could not be verified.", StatusCodes.Conflict);
    }
    const returnUrl = new URL("/user-settings?tab=payment", config.STRIPE_SUCCESS_URL).toString();
    const session = await stripe.checkout.sessions.create({
      mode: "setup",
      customer: customerId,
      payment_method_types: ["card"],
      success_url: returnUrl,
      cancel_url: returnUrl,
      metadata: {
        purpose: "recurring_payment_method_update",
        userId,
        subscriptionId: subscription.id,
      },
    });
    return responseUtilities.handleServicesResponse(StatusCodes.OK, "Payment method update session created", { sessionUrl: session.url });
  },
);

const createCheckoutSession = errorUtilities.withServiceErrorHandling(
  async (subscriptionType: string, userId: string, useremail: string) => {
    const plan = await subscriptionPlanRepositories.getOne({
      planType: subscriptionType,
    });

    if (!plan) {
      throw errorUtilities.createError(
        "Subscription plan not found",
        StatusCodes.NotFound,
      );
    }

    const user = await usersRepositories.getOne({ id: userId });

    if (!user) {
      throw errorUtilities.createError("User not found", StatusCodes.NotFound);
    }

    // Cancellation at period end stops renewal, not the existing access period.
    // Keep the existing ACTIVE guard (including trials and lifetime). Check
    // both statuses in one query so a transition to CANCELLING cannot bypass it.
    const blockingSubscription = await userSubscriptionRepositories.getOne({
      userId,
      [Op.or]: [
        { status: SubscriptionStatus.ACTIVE },
        {
          status: SubscriptionStatus.CANCELLING,
          endDate: { [Op.gt]: new Date() },
        },
      ],
    });

    if (blockingSubscription) {
      throw errorUtilities.createError(
        "You already have a subscription. You cannot start another subscription until your current subscription has ended.",
        StatusCodes.Conflict,
      );
    }

    const isFirstTimeSubscriber = Number(user.noOfSubscriptions || 0) === 0;
    const existingCustomerId = user.stripeCustomerId || undefined;

    let priceId: string;
    let paymentMode: "subscription" | "payment" | "setup" = "subscription";
    let initialTransactionStatus = TransactionStatus.PENDING;

    const sessionParams: Stripe.Checkout.SessionCreateParams = {
      success_url: `${config.STRIPE_SUCCESS_URL}?type=${subscriptionType}`,
      cancel_url: `${config.STRIPE_FAILURE_URL}?type=${subscriptionType}`,
      metadata: {
        userId,
        planId: plan.id,
        planType: plan.planType,
      },
      customer_email: useremail,
      currency: plan.currency,
      ...(existingCustomerId ? { customer: existingCustomerId } : {}),
    };

    switch (subscriptionType) {
      case PaymentOptions.MONTHLY_SUBSCRIPTION:
        priceId = process.env.MONTHLY_SUBSCRIPTION_PRICE_ID || "";
        paymentMode = "subscription";
        break;
      case PaymentOptions.ANNUAL_SUBSCRIPTION:
        priceId = process.env.ANNUAL_SUBSCRIPTION_PRICE_ID || "";
        paymentMode = "subscription";
        break;
      case PaymentOptions.LIFETIME_SUBSCRIPTION:
        priceId = process.env.LIFTIME_SUBSCRIPTION_PRICE_ID || "";
        // First-time subscribers: save the card now (no charge), the delayed-charge
        // cron job triggers the actual one-time payment after the 7-day trial.
        // Repeat purchasers: charge immediately, as before.
        paymentMode = isFirstTimeSubscriber ? "setup" : "payment";
        break;
      default:
        throw errorUtilities.createError(
          StripeResponses.INVALID_SUBSCRIPTION_TYPE,
          StatusCodes.BadRequest,
        );
    }

    if (paymentMode === "setup") {
      sessionParams.payment_method_types = ["card"];
      // Setup mode only collects/saves a payment method - no line items, no charge.
      initialTransactionStatus = TransactionStatus.PENDING;
    } else {
      sessionParams.payment_method_types = ["card"];
      sessionParams.line_items = [
        {
          price: priceId,
          quantity: 1,
        },
      ];

      if (paymentMode === "subscription" && isFirstTimeSubscriber) {
        sessionParams.subscription_data = {
          trial_period_days: TRIAL_PERIOD_DAYS,
        };
      }
    }

    sessionParams.mode = paymentMode;

    try {
      const session = await stripe.checkout.sessions.create(sessionParams);
      const transactionData = {
        id: v4(),
        userId,
        paymentGateway: PaymentGateway.STRIPE,
        gatewayTransactionId: session.id,
        gatewayCustomerId: (session.customer as string) || null,
        transactionType: TransactionType.SUBSCRIPTION,
        amount: plan.price,
        currency: plan.currency,
        status: initialTransactionStatus,
        planType: plan.planType,
        planId: plan.id,
        description: `${plan.planType} subscription payment`,
        metadata: {
          checkoutSessionId: session.id,
          planName: plan.planType,
        },
      };

      const transaction =
        await transactionsRepositories.create(transactionData);
      return responseUtilities.handleServicesResponse(
        StatusCodes.OK,
        StripeResponses.PROCESS_SUCCESSFUL,
        {
          sessionId: session.id,
          sessionUrl: session.url,
          transactionId: transaction.id,
        },
      );
    } catch (error: any) {
      console.error("Error creating Stripe checkout session:", error);
      throw errorUtilities.createError(
        `${StripeResponses.UNSUCCESSFUL_PROCESS}: ${error.message}`,
        StatusCodes.InternalServerError,
      );
    }
  },
);

// Handle payment_intent.succeeded
const handlePaymentIntentSucceeded = errorUtilities.withServiceErrorHandling(
  async (session: any) => {
    console.log("Processing succeeded:", session);

    const transaction = await transactionsRepositories.getOne({
      gatewayTransactionId: session.id,
      paymentGateway: PaymentGateway.STRIPE,
    });

    console.log("trans", transaction);

    if (!transaction) {
      console.warn(`Transaction not found for payment intent: ${session.id}`);
      return;
    }

    const transactionUpdate = await transactionsRepositories.updateOne(
      {
        gatewayTransactionId: session.id,
        paymentGateway: PaymentGateway.STRIPE,
      },
      {
        status: TransactionStatus.SUCCESS,
        paidAt: new Date(),
        amount: session.amount_total / 100,
        currency: session.currency.toUpperCase(),
        paymentMethod: "card",
        metadata: {
          ...transaction.metadata,
          stripeSessionId: session.id,
          stripePaymentIntentId: session.payment_intent,
          stripeSubscriptionId: session.subscription,
        },
      },
    );
    if (
      transaction.transactionType === TransactionType.SUBSCRIPTION ||
      transaction.transactionType === TransactionType.RENEWAL
    ) {
      await userSubscriptionService.createOrUpdateUserSubscription(transaction);
    }

    console.log(
      `Payment succeeded for transaction: ${transaction.id}, ${transactionUpdate}`,
    );
    return responseUtilities.handleServicesResponse(
      StatusCodes.OK,
      StripeResponses.PROCESS_SUCCESSFUL,
      transactionUpdate,
    );
  },
);

// Handle payment_intent.payment_failed
const handlePaymentIntentFailed = errorUtilities.withServiceErrorHandling(
  async (session: any) => {
    console.log("Processing payment_intent.payment_failed:", session.id);

    const transaction = await transactionsRepositories.getOne({
      gatewayTransactionId: session.id,
      paymentGateway: PaymentGateway.STRIPE,
    });

    if (!transaction) {
      console.warn(`Transaction not found for payment intent: ${session.id}`);
      return;
    }

    const transactionUpdate = await transactionsRepositories.updateOne(
      {
        gatewayTransactionId: session.id,
        paymentGateway: PaymentGateway.STRIPE,
      },
      {
        status: TransactionStatus.FAILED,
        failedAt: new Date(),
        failureReason: session.last_payment_error?.message || "Payment failed",
        failureCode: session.last_payment_error?.code || "unknown",
        paymentMethod: "card",
        metadata: {
          ...transaction.metadata,
          stripeError: session.last_payment_error,
        },
      },
    );

    console.log(`Payment failed for transaction: ${transaction.id}`);
    return responseUtilities.handleServicesResponse(
      StatusCodes.NotImplemented,
      StripeResponses.UNSUCCESSFUL_PROCESS,
      transactionUpdate,
    );
  },
);

// Handle customer.subscription.deleted
const handleSubscriptionDeleted = errorUtilities.withServiceErrorHandling(
  async (subscription: any) => {
    console.log("Processing customer.subscription.deleted:", subscription.id);

    const userSubscription = await userSubscriptionRepositories.getOne({
      gatewaySubscriptionId: subscription.id,
    });

    if (!userSubscription) {
      console.warn(`Subscription not found for: ${subscription.id}`);
      return;
    }

    // Only update if not already cancelled (handles both immediate and period-end cancellations)
    if (userSubscription.status !== SubscriptionStatus.CANCELLED) {
      await userSubscriptionRepositories.updateOne(
        { id: userSubscription.id },
        {
          status: SubscriptionStatus.CANCELLED,
          endDate: new Date(),
          metadata: {
            finalizedAt: new Date(),
          },
        },
      );
    }

    console.log(`Subscription finalized as cancelled: ${subscription.id}`);

    return responseUtilities.handleServicesResponse(
      StatusCodes.OK,
      "Subscription deletion processed",
      userSubscription,
    );
  },
);

const handleInvoicePaymentSucceeded = errorUtilities.withServiceErrorHandling(
  async (invoice: any) => {
    if (scheduledInvoicePlan(invoice)) {
      const { reconcileRecurringChangeInvoice } = await import("./recurringPlanChangeInvoice");
      await reconcileRecurringChangeInvoice(invoice, true);
      return responseUtilities.handleServicesResponse(StatusCodes.OK, "Scheduled plan invoice processed", null);
    }

    console.log("Processing invoice.payment_succeeded:", invoice.id);

    const existingTransaction = await transactionsRepositories.getOne({
      gatewayTransactionId: invoice.id,
      paymentGateway: PaymentGateway.STRIPE,
    });

    // A failed invoice can later be paid by Stripe's retry mechanism.
    // Reuse its existing gateway-unique transaction ID rather than skipping
    // success forever or attempting a duplicate insert.
    if (existingTransaction &&
        [TransactionStatus.REFUNDED, TransactionStatus.CANCELLED].includes(existingTransaction.status)) {
      // A replayed payment-success event must not reinstate reversed access.
      console.warn(`Ignoring previously reversed invoice: ${invoice.id}`);
      return;
    }

    // Skip if this is the first invoice (already handled by checkout.session.completed)
    if (invoice.billing_reason === "subscription_create") {
      console.log(
        "Skipping first invoice - already handled by checkout.session.completed",
      );
      return;
    }

    // This handles subscription renewals. Stripe can expose the subscription ID in
    // nested invoice fields depending on the invoice shape, so we resolve it safely.
    const subscriptionId =
      invoice.subscription ??
      invoice.parent?.subscription_details?.subscription ??
      invoice.lines?.data?.[0]?.parent?.subscription_item_details?.subscription;
    const customerId = invoice.customer;

    if (!subscriptionId) {
      console.warn(
        `Skipping invoice.payment_succeeded for invoice ${invoice.id}: missing subscription id in payload`,
      );
      return;
    }

    // Find the user's existing subscription by Stripe subscription ID
    const userSubscription = await userSubscriptionRepositories.getOne({
      gatewaySubscriptionId: subscriptionId,
    });
    // A paid retry may recover a FAILED subscription. Do not silently
    // resurrect intentionally cancelled or expired accounts.
    if (userSubscription && ![SubscriptionStatus.ACTIVE, SubscriptionStatus.FAILED].includes(userSubscription.status)) {
      console.warn(`Ignoring paid invoice for non-renewable subscription ${subscriptionId}`);
      return;
    }

    if (!userSubscription) {
      console.warn(
        `Eligible subscription not found for Stripe subscription: ${subscriptionId}`,
      );
      return;
    }

    const plan = (await subscriptionPlanRepositories.getOne({
      id: userSubscription.planId,
    })) as unknown as any;

    const paidAtUnix =
      invoice.status_updated_at ??
      invoice.status_transitions?.paid_at ??
      invoice.effective_at ??
      Math.floor(Date.now() / 1000);

    const transactionData = {
      id: v4(),
      userId: userSubscription.userId,
      paymentGateway: PaymentGateway.STRIPE,
      gatewayTransactionId: invoice.id,
      gatewayCustomerId: customerId,
      gatewaySubscriptionId: subscriptionId,
      transactionType: TransactionType.RENEWAL,
      amount: invoice.amount_paid / 100,
      currency: invoice.currency.toUpperCase(),
      status: TransactionStatus.SUCCESS,
      planType: plan.planType,
      planId: userSubscription.planId,
      paidAt: new Date(paidAtUnix * 1000),
      paymentMethod: "card",
      description: `${plan.planType} subscription renewal`,
      metadata: {
        stripeInvoiceId: invoice.id,
        stripeSubscriptionId: subscriptionId,
        stripePaymentIntentId: invoice.payment_intent,
        stripePeriodEnd: invoice.lines?.data?.[0]?.period?.end
          ? new Date(Number(invoice.lines.data[0].period.end) * 1000).toISOString()
          : null,
        billingReason: invoice.billing_reason,
        invoiceUrl: invoice.hosted_invoice_url,
        paidAtUnix,
      },
    };

    const periodEndUnix = invoice.lines?.data?.[0]?.period?.end;
    if (!periodEndUnix || !Number.isFinite(Number(periodEndUnix))) {
      throw errorUtilities.createError(
        "Paid renewal is missing a verified billing period end",
        StatusCodes.BadRequest,
      );
    }
    const periodEnd = new Date(Number(periodEndUnix) * 1000);

    const transaction = existingTransaction
      ? await transactionsRepositories.updateOne(
          { id: existingTransaction.id },
          { ...transactionData, id: existingTransaction.id },
        )
      : await transactionsRepositories.create(transactionData);

    // Recover the exact existing Stripe subscription after a successful
    // renewal/retry. Do not create another subscription row and do not
    // move its start date forward on every webhook delivery.
    await userSubscriptionRepositories.updateOne(
      { id: userSubscription.id },
      {
        status: SubscriptionStatus.ACTIVE,
        endDate: periodEnd,
        renewalDate: periodEnd,
        trialEndsAt: null,
      },
    );

    console.log(`Renewal payment succeeded for transaction: ${transaction.id}`);

    return responseUtilities.handleServicesResponse(
      StatusCodes.OK,
      StripeResponses.PROCESS_SUCCESSFUL,
      transaction,
    );
  },
);

const handleCheckoutSessionCompleted = errorUtilities.withServiceErrorHandling(
  async (session: any) => {
    console.log("Processing checkout.session.completed:", session.id);
    if (session.metadata?.purpose === "recurring_payment_method_update") {
      if (session.mode !== "setup" || session.status !== "complete" ||
          typeof session.customer !== "string" || typeof session.setup_intent !== "string") {
        throw errorUtilities.createError("Invalid payment update session.", StatusCodes.Conflict);
      }
      const { userId, subscriptionId } = session.metadata;
      const current = await userSubscriptionRepositories.getCurrentForBilling(userId);
      if (!current || current.gatewaySubscriptionId !== subscriptionId ||
          !current.endDate || new Date(current.endDate) <= new Date()) return;
      const { users_service_db } = await import("../../../../config/databases");
      return await withRecurringBillingLock(users_service_db, current.id, async () => {
        const latest = await userSubscriptionRepositories.getCurrentForBilling(userId);
        if (!latest || latest.gatewaySubscriptionId !== subscriptionId ||
            !latest.endDate || new Date(latest.endDate) <= new Date()) return;
        const plan = await subscriptionPlanRepositories.getOne({ id: latest.planId });
        const user = await usersRepositories.getOne({ id: userId });
        const ownership = await transactionsRepositories.getOne({
          userId, paymentGateway: PaymentGateway.STRIPE,
          gatewaySubscriptionId: subscriptionId, gatewayCustomerId: session.customer,
          status: { [Op.in]: [TransactionStatus.SUCCESS, TransactionStatus.TRIALING] },
        });
        const subscription = await stripe.subscriptions.retrieve(subscriptionId);
        const customerId = typeof subscription.customer === "string" ? subscription.customer : subscription.customer.id;
        if (!plan || !isRecurringPlan(plan.planType) || !user || !ownership ||
            customerId !== session.customer ||
            (user.stripeCustomerId && user.stripeCustomerId !== customerId) ||
            !["active", "trialing"].includes(subscription.status)) return;
        const intent = await stripe.setupIntents.retrieve(session.setup_intent);
        if (intent.status !== "succeeded" || intent.customer !== customerId ||
            typeof intent.payment_method !== "string") {
          throw errorUtilities.createError("Payment method verification failed.", StatusCodes.Conflict);
        }
        const method = await stripe.paymentMethods.retrieve(intent.payment_method);
        if (method.customer !== customerId) {
          throw errorUtilities.createError("Payment method ownership mismatch.", StatusCodes.Conflict);
        }
        const previous = Number(subscription.metadata.zabbotPaymentUpdateCreated || 0);
        if (previous >= session.created) return;
        if (subscription.schedule) {
          const scheduleId = typeof subscription.schedule === "string" ? subscription.schedule : subscription.schedule.id;
          const schedule = await stripe.subscriptionSchedules.retrieve(scheduleId);
          const idOf = (value: any): string | undefined => typeof value === "string" ? value : value?.id;
          if (schedule.status !== "active" || idOf(schedule.subscription) !== subscriptionId ||
              schedule.metadata?.zabbotRecurringChange !== "v1" ||
              schedule.metadata?.zabbotScheduleId !== scheduleId || !schedule.current_phase) {
            throw errorUtilities.createError("Subscription schedule could not be verified.", StatusCodes.Conflict);
          }
          const phases = schedule.phases.filter(p => p.end_date > schedule.current_phase!.start_date);
          // Only reconstruct the standard phases produced by Zabbot's own plan-change service.
          if (!phases.length || phases.length > 2 || phases[0].start_date !== schedule.current_phase.start_date ||
              phases.some(p => p.items.length !== 1 || p.items[0].quantity !== 1 ||
                p.collection_method !== "charge_automatically" || p.discounts?.length ||
                p.add_invoice_items?.length || p.default_tax_rates?.length ||
                p.items[0].discounts?.length || p.items[0].tax_rates?.length ||
                p.application_fee_percent || p.transfer_data || p.on_behalf_of)) {
            throw errorUtilities.createError("Customized billing schedule requires reconciliation.", StatusCodes.Conflict);
          }
          const updated = await stripe.subscriptionSchedules.update(scheduleId, {
            end_behavior: schedule.end_behavior,
            proration_behavior: "none",
            phases: phases.map(p => ({
              start_date: p.start_date,
              end_date: p.end_date,
              items: [{ price: idOf(p.items[0].price)!, quantity: 1 }],
              collection_method: "charge_automatically",
              default_payment_method: method.id,
              proration_behavior: "none",
              ...(p.trial_end ? { trial_end: p.trial_end } : {}),
              ...(p.billing_cycle_anchor ? { billing_cycle_anchor: p.billing_cycle_anchor } : {}),
              ...(p.metadata ? { metadata: p.metadata } : {}),
              ...(p.automatic_tax ? { automatic_tax: {
                enabled: p.automatic_tax.enabled,
                ...(p.automatic_tax.liability ? { liability: {
                  type: p.automatic_tax.liability.type,
                  ...(idOf(p.automatic_tax.liability.account) ? { account: idOf(p.automatic_tax.liability.account) } : {}),
                } } : {}),
              } } : {}),
            })),
          }, { idempotencyKey: "zabbot-schedule-payment-update-" + session.id });
          if (updated.phases.filter(p => p.end_date > schedule.current_phase!.start_date).some(p => idOf(p.default_payment_method) !== method.id)) {
            throw new Error("Stripe did not confirm scheduled payment method update.");
          }
        }
        await stripe.subscriptions.update(subscriptionId, {
          default_payment_method: method.id,
          proration_behavior: "none",
          metadata: { zabbotPaymentUpdateCreated: String(session.created) },
        }, { idempotencyKey: "zabbot-payment-update-" + session.id });
      });
    }


    const transaction = await transactionsRepositories.getOne({
      gatewayTransactionId: session.id,
      paymentGateway: PaymentGateway.STRIPE,
    });

    if (!transaction) {
      console.warn(`Transaction not found for checkout session: ${session.id}`);
      return;
    }

    if (
      transaction.status === TransactionStatus.SUCCESS ||
      transaction.status === TransactionStatus.TRIALING
    ) {
      console.log(
        `Skipping already-processed checkout.session.completed event: ${session.id}`,
      );
      return;
    }

    if (session.mode === "setup") {
      // Lifetime plan trial grant: no charge yet, just save the card and give
      // access now. The delayed-charge cron job bills the saved card in 7 days.
      const setupIntent = await stripe.setupIntents.retrieve(
        session.setup_intent as string,
      );
      const paymentMethodId = setupIntent.payment_method as string;
      const customerId = session.customer as string;
      const trialEndsAt = new Date(
        Date.now() + TRIAL_PERIOD_DAYS * 24 * 60 * 60 * 1000,
      );

      if (customerId) {
        const user = await usersRepositories.getOne({ id: transaction.userId });
        if (user && !user.stripeCustomerId) {
          await usersRepositories.updateOne(
            { id: transaction.userId },
            { stripeCustomerId: customerId },
          );
        }
      }

      const transactionUpdate = await transactionsRepositories.updateOne(
        {
          gatewayTransactionId: session.id,
          paymentGateway: PaymentGateway.STRIPE,
        },
        {
          status: TransactionStatus.TRIALING,
          gatewayCustomerId: customerId,
          paymentMethodId,
          scheduledChargeAt: trialEndsAt,
          metadata: {
            ...transaction.metadata,
            stripeSessionId: session.id,
            stripeSetupIntentId: session.setup_intent,
          },
        },
      );

      await userSubscriptionService.createOrUpdateUserSubscription(
        transaction,
        { grantTrialOnly: true, stripeDates: { trialEndsAt } },
      );

      if (transaction.transactionType === TransactionType.SUBSCRIPTION) {
        await queueAdminAlert("subscription", transaction.userId, transaction.id);
        await ensureLeaderboardRow(transaction.userId).catch(error =>
          console.error("Subscriber leaderboard row initialization failed", transaction.userId, error),
        );
      }
      console.log(`Lifetime trial granted for transaction: ${transaction.id}`);
      return responseUtilities.handleServicesResponse(
        StatusCodes.OK,
        StripeResponses.PROCESS_SUCCESSFUL,
        transactionUpdate,
      );
    }

    if (session.mode === "subscription") {
      const stripeSubscription = await stripe.subscriptions.retrieve(
        session.subscription as string,
      );
      // Bind the customer only to the user owning this server-created checkout.
      // A conditional SQL update prevents concurrent events from overwriting a binding.
      const verifiedCustomerId = typeof stripeSubscription.customer === "string"
        ? stripeSubscription.customer : stripeSubscription.customer.id;
      if (session.status === "complete" &&
          ["active", "trialing"].includes(stripeSubscription.status) &&
          session.metadata?.userId === transaction.userId &&
          typeof session.customer === "string" &&
          session.customer === verifiedCustomerId &&
          verifiedCustomerId.startsWith("cus_") &&
          (!transaction.gatewayCustomerId || transaction.gatewayCustomerId === verifiedCustomerId)) {
        await usersRepositories.updateMany(
          { id: transaction.userId, stripeCustomerId: { [Op.is]: null } },
          { stripeCustomerId: verifiedCustomerId },
        );
      }
      const isTrialing = stripeSubscription.status === "trialing";
      // Stripe moved current_period_end/start to the subscription item level.
      const currentPeriodEnd =
        stripeSubscription.items.data[0]?.current_period_end;
      const periodEnd = currentPeriodEnd
        ? new Date(currentPeriodEnd * 1000)
        : null;
      const trialEndsAt = stripeSubscription.trial_end
        ? new Date(stripeSubscription.trial_end * 1000)
        : null;

      const transactionUpdate = await transactionsRepositories.updateOne(
        {
          gatewayTransactionId: session.id,
          paymentGateway: PaymentGateway.STRIPE,
        },
        isTrialing
          ? {
              // No charge yet - Stripe won't bill until the trial ends.
              status: TransactionStatus.TRIALING,
              gatewayCustomerId: session.customer as string,
              gatewaySubscriptionId: session.subscription as string,
              metadata: {
                ...transaction.metadata,
                stripeSessionId: session.id,
                stripeSubscriptionId: session.subscription,
              },
            }
          : {
              status: TransactionStatus.SUCCESS,
              paidAt: new Date(),
              amount: session.amount_total / 100,
              currency: session.currency.toUpperCase(),
              paymentMethod: "card",
              gatewayCustomerId: session.customer as string,
              gatewaySubscriptionId: session.subscription as string,
              metadata: {
                ...transaction.metadata,
                stripeSessionId: session.id,
                stripePaymentIntentId: session.payment_intent,
                stripeSubscriptionId: session.subscription,
                stripePeriodEnd: periodEnd?.toISOString() ?? null,
              },
            },
      );

      if (
        transaction.transactionType === TransactionType.SUBSCRIPTION ||
        transaction.transactionType === TransactionType.RENEWAL
      ) {
        await userSubscriptionService.createOrUpdateUserSubscription(
          transaction,
          { stripeDates: { trialEndsAt, periodEnd } },
        );
      }

      if (transaction.transactionType === TransactionType.SUBSCRIPTION) {
        await queueAdminAlert("subscription", transaction.userId, transaction.id);
        await ensureLeaderboardRow(transaction.userId).catch(error =>
          console.error("Subscriber leaderboard row initialization failed", transaction.userId, error),
        );
      }
      console.log(
        `Subscription checkout completed for transaction: ${transaction.id}`,
      );
      return responseUtilities.handleServicesResponse(
        StatusCodes.OK,
        StripeResponses.PROCESS_SUCCESSFUL,
        transactionUpdate,
      );
    }

    // mode === "payment": lifetime plan, repeat purchaser - unchanged immediate charge.
    const transactionUpdate = await transactionsRepositories.updateOne(
      {
        gatewayTransactionId: session.id,
        paymentGateway: PaymentGateway.STRIPE,
      },
      {
        status: TransactionStatus.SUCCESS,
        paidAt: new Date(),
        amount: session.amount_total / 100,
        currency: session.currency.toUpperCase(),
        paymentMethod: "card",
        gatewayCustomerId: session.customer as string,
        metadata: {
          ...transaction.metadata,
          stripeSessionId: session.id,
          stripePaymentIntentId: session.payment_intent,
        },
      },
    );

    if (
      transaction.transactionType === TransactionType.SUBSCRIPTION ||
      transaction.transactionType === TransactionType.RENEWAL
    ) {
      await userSubscriptionService.createOrUpdateUserSubscription(transaction);
    }

    if (transaction.transactionType === TransactionType.SUBSCRIPTION) {
      await queueAdminAlert("subscription", transaction.userId, transaction.id);
        await ensureLeaderboardRow(transaction.userId).catch(error =>
          console.error("Subscriber leaderboard row initialization failed", transaction.userId, error),
        );
    }
    console.log(`Payment succeeded for transaction: ${transaction.id}`);
    return responseUtilities.handleServicesResponse(
      StatusCodes.OK,
      StripeResponses.PROCESS_SUCCESSFUL,
      transactionUpdate,
    );
  },
);

// Handle failed renewal payments
const handleInvoicePaymentFailed = errorUtilities.withServiceErrorHandling(
  async (invoice: any) => {
    if (scheduledInvoicePlan(invoice)) {
      const { reconcileRecurringChangeInvoice } = await import("./recurringPlanChangeInvoice");
      await reconcileRecurringChangeInvoice(invoice, false);
      return responseUtilities.handleServicesResponse(StatusCodes.OK, "Scheduled plan invoice processed", null);
    }

    console.log("Processing invoice.payment_failed:", invoice.id);

    const existingTransaction = await transactionsRepositories.getOne({
      gatewayTransactionId: invoice.id,
      paymentGateway: PaymentGateway.STRIPE,
    });

    if (existingTransaction) {
      console.log(
        `Skipping already-processed invoice.payment_failed event: ${invoice.id}`,
      );
      return;
    }

    const subscriptionId = invoice.subscription;

    const userSubscription = await userSubscriptionRepositories.getOne({
      gatewaySubscriptionId: subscriptionId,
    });

    if (!userSubscription) {
      console.warn(`Subscription not found for: ${subscriptionId}`);
      return;
    }

    const plan = await subscriptionPlanRepositories.getOne({
      id: userSubscription.planId,
    });

    if (!plan) {
      throw errorUtilities.createError(
        "Subscription plan not found",
        StatusCodes.NotFound,
      );
    }

    // Create failed transaction record
    const transactionData = {
      id: v4(),
      userId: userSubscription.userId,
      paymentGateway: PaymentGateway.STRIPE,
      gatewayTransactionId: invoice.id,
      gatewayCustomerId: invoice.customer,
      gatewaySubscriptionId: subscriptionId,
      transactionType: TransactionType.RENEWAL,
      amount: invoice.amount_due / 100,
      currency: invoice.currency.toUpperCase(),
      status: TransactionStatus.FAILED,
      planType: plan.planType,
      planId: userSubscription.planId,
      description: `Failed ${plan.planType} renewal payment`,
      metadata: {
        stripeInvoiceId: invoice.id,
        stripeSubscriptionId: subscriptionId,
        attemptCount: invoice.attempt_count,
        nextPaymentAttempt: invoice.next_payment_attempt,
        failureReason:
          invoice.last_finalization_error?.message || "Payment failed",
      },
    };

    await transactionsRepositories.create(transactionData);

    // Update subscription status to PAYMENT_FAILED (but don't cancel yet - Stripe will retry)
    await userSubscriptionRepositories.updateOne(
      { id: userSubscription.id },
      {
        status: SubscriptionStatus.FAILED,
        metadata: {
          lastPaymentFailure: new Date(),
          paymentRetryCount: invoice.attempt_count,
        },
      },
    );

    // Send payment failure notification to user
    // await emailService.sendPaymentFailedEmail(userSubscription.userId, {
    //   amount: invoice.amount_due / 100,
    //   nextAttempt: invoice.next_payment_attempt ? new Date(invoice.next_payment_attempt * 1000) : null,
    // });

    console.log(
      `Payment failed for subscription: ${subscriptionId}, attempt: ${invoice.attempt_count}`,
    );

    return responseUtilities.handleServicesResponse(
      StatusCodes.OK,
      "Payment failure processed",
      transactionData,
    );
  },
);

// Optional: Handle upcoming renewal notification
const handleUpcomingInvoice = errorUtilities.withServiceErrorHandling(
  async (invoice: any) => {
    console.log("Processing invoice.upcoming:", invoice.id);

    const subscriptionId = invoice.subscription;

    const userSubscription = await userSubscriptionRepositories.getOne({
      gatewaySubscriptionId: subscriptionId,
    });

    if (!userSubscription) {
      console.warn(`Subscription not found for: ${subscriptionId}`);
      return;
    }

    // Send renewal reminder email to user
    // await emailService.sendRenewalReminderEmail(userSubscription.userId, {
    //   amount: invoice.amount_due / 100,
    //   renewalDate: new Date(invoice.period_end * 1000),
    //   planType: userSubscription.planType,
    // });

    console.log(`Renewal reminder sent for subscription: ${subscriptionId}`);

    return responseUtilities.handleServicesResponse(
      StatusCodes.OK,
      "Renewal reminder processed",
      null,
    );
  },
);

const cancelUserSubscription = errorUtilities.withServiceErrorHandling(
  async (
    userId: string,
    subscriptionId: string,
    cancelImmediately: boolean = false,
  ) => {
    // Get the user's subscription from your database
    try {
      const { users_service_db } = await import("../../../../config/databases");
      return await withRecurringBillingLock(users_service_db, subscriptionId, async transaction => {
    const userSubscription = await userSubscriptionRepositories.getOne({
      id: subscriptionId,
      userId: userId,
      status: SubscriptionStatus.ACTIVE,
    }, null, undefined, transaction);

    if (!userSubscription) {
      throw errorUtilities.createError(
        "Active subscription not found",
        StatusCodes.NotFound,
      );
    }

    if (!userSubscription.gatewaySubscriptionId) {
      throw errorUtilities.createError(
        "Stripe subscription ID not found",
        StatusCodes.BadRequest,
      );
    }

    try {
      // Only Stripe recurring subscriptions can have an attached schedule.
      // Do not alter the existing cancellation path for other identifiers.
      const handledSchedule = userSubscription.gatewaySubscriptionId.startsWith("sub_")
        ? await cancelWithRecurringSchedule(
            stripe, userSubscription.gatewaySubscriptionId, userSubscription.endDate, cancelImmediately,
          )
        : false;
      if (cancelImmediately) {
        // Cancel immediately - user loses access right away
        if (!handledSchedule) await stripe.subscriptions.cancel(
          userSubscription.gatewaySubscriptionId,
        );

        // Update in your database
        await userSubscriptionRepositories.updateOne(
          { id: userSubscription.id },
          {
            status: SubscriptionStatus.CANCELLED,
            endDate: new Date(),
            cancelledAt: new Date(),
            metadata: {
              cancellationReason: "user_requested",
              cancelledBy: "user",
              cancelledImmediately: true,
            },
          }, transaction,
        );

        console.log(
          `Subscription cancelled immediately: ${userSubscription.gatewaySubscriptionId}`,
        );
      } else {
        // Cancel at period end - user keeps access until renewal date
        if (!handledSchedule) await stripe.subscriptions.update(
          userSubscription.gatewaySubscriptionId,
          {
            cancel_at_period_end: true,
          },
        );

        // Update in your database
        await userSubscriptionRepositories.updateOne(
          { id: userSubscription.id },
          {
            status: SubscriptionStatus.CANCELLING, // New status: active but won't renew
            cancelledAt: new Date(),
            metadata: {
              cancellationReason: "user_requested",
              cancelledBy: "user",
              cancelAtPeriodEnd: true,
              // periodEnd: new Date(updatedSubscription.current_period_end * 1000),
            },
          }, transaction,
        );

        console.log(
          `Subscription will cancel at period end: ${userSubscription.endDate}`,
        );
      }

      return responseUtilities.handleServicesResponse(
        StatusCodes.OK,
        "Subscription cancelled successfully",
        {
          subscriptionId: userSubscription.id,
          cancelledImmediately: cancelImmediately,
          accessUntil: cancelImmediately
            ? new Date()
            : userSubscription.endDate,
        },
      );
    } catch (error: any) {
      if (error instanceof PlanChangeConflict) {
        throw errorUtilities.createError(error.message, StatusCodes.Conflict);
      }
      console.error("Stripe cancellation error:", error);
      throw errorUtilities.createError(
        `Failed to cancel subscription: ${error.message}`,
        StatusCodes.InternalServerError,
      );
    }
      });
    } catch (error) {
      if (error instanceof PlanChangeConflict) {
        throw errorUtilities.createError(error.message, StatusCodes.Conflict);
      }
      throw error;
    }
  },
);

// Reactivate a subscription (if user changes their mind before period end)
const reactivateUserSubscription = errorUtilities.withServiceErrorHandling(
  async (userId: string, subscriptionId: string) => {
    const userSubscription = await userSubscriptionRepositories.getOne({
      id: subscriptionId,
      userId: userId,
      status: SubscriptionStatus.CANCELLING,
    });

    if (!userSubscription) {
      throw errorUtilities.createError(
        "Cancelling subscription not found",
        StatusCodes.NotFound,
      );
    }

    if (!userSubscription.gatewaySubscriptionId) {
      throw errorUtilities.createError(
        "Stripe subscription ID not found",
        StatusCodes.BadRequest,
      );
    }

    try {
      // Reactivate in Stripe
      const reactivatedSubscription = await stripe.subscriptions.update(
        userSubscription.gatewaySubscriptionId,
        {
          cancel_at_period_end: false,
        },
      );

      // Update in your database
      await userSubscriptionRepositories.updateOne(
        { id: userSubscription.id },
        {
          status: SubscriptionStatus.ACTIVE,
          cancelledAt: null,
          metadata: {
            reactivatedAt: new Date(),
            cancelAtPeriodEnd: false,
          },
        },
      );

      console.log(
        `Subscription reactivated: ${userSubscription.gatewaySubscriptionId}`,
      );

      return responseUtilities.handleServicesResponse(
        StatusCodes.OK,
        "Subscription reactivated successfully",
        {
          subscriptionId: userSubscription.id,
          renewalDate: userSubscription.renewalDate,
        },
      );
    } catch (error: any) {
      console.error("Stripe reactivation error:", error);
      throw errorUtilities.createError(
        `Failed to reactivate subscription: ${error.message}`,
        StatusCodes.InternalServerError,
      );
    }
  },
);

export default {
  createPaymentMethodUpdateSession,
  getPlanChangeOptions,
  scheduleUserPlanChange,
  createCheckoutSession,
  handlePaymentIntentSucceeded,
  handlePaymentIntentFailed,
  handleSubscriptionDeleted,
  handleInvoicePaymentSucceeded,
  handleCheckoutSessionCompleted,
  handleInvoicePaymentFailed,
  handleUpcomingInvoice,
  reactivateUserSubscription,
  cancelUserSubscription,
};
