import cron from "node-cron";
import { QueryTypes } from "sequelize";
import { users_service_db } from "../config/databases";
import { checkedAlertUserId, isEligibleAdminAlertUser } from "../shared/admin-alerts/workerUser";
import Transactions from "../shared/entities/payment-service-entities/transactions/transactions";
import UserSubscriptions from "../shared/entities/payment-service-entities/subscriptions/userSubscriptions";
import UserLeaderboard from "../shared/entities/user-service-entities/leaderboard/leaderboard.entities";
import { publicLeaderboardName } from "../shared/leaderboard/publicName";
import nodemailerService from "../notification-service/src/services/nodemailerService";
import { isNewCompletedCheckout, retrySeconds } from "../shared/admin-alerts/alertPolicy";

interface AlertUser {
  id: string;
  email: string;
  role: string;
  firstName: string;
  lastName: string;
  isVerified: boolean;
  registerMethod: string;
  verifiedAt: Date | null;
}

interface AlertRow {
  event_key: string;
  event_type: "registration" | "subscription" | "name_change";
  user_id: string;
  reference_id: string | null;
  payload: { oldName?: string; newName?: string } | null;
  attempts: number;
  created_at: Date | string;
}

const RECIPIENT = process.env.ZABBOT_ADMIN_NOTIFICATION_EMAIL || "FINANCE@Zabbot.com";
const MAX_ATTEMPTS = 8;
const flagEnabled = () => process.env.ZABBOT_ADMIN_ALERTS_ENABLED === "true";

/** Claim work atomically so multiple backend instances don't process the same event. */
async function claimAlerts(): Promise<AlertRow[]> {
  return users_service_db.query<AlertRow>(
    `WITH due AS (
       SELECT event_key
       FROM public.zabbot_admin_email_outbox
       WHERE (status = 'pending' AND next_attempt_at <= now())
          OR (status = 'processing' AND locked_at < now() - interval '10 minutes')
       ORDER BY created_at
       LIMIT 20
       FOR UPDATE SKIP LOCKED
     )
     UPDATE public.zabbot_admin_email_outbox o
        SET status = 'processing', locked_at = now(), attempts = attempts + 1
       FROM due
      WHERE o.event_key = due.event_key
     RETURNING o.event_key, o.event_type, o.user_id, o.reference_id, o.payload,
               o.attempts, o.created_at`,
    { type: QueryTypes.SELECT },
  );
}

async function sendAlert(row: AlertRow): Promise<void> {
  // Use the same public.users table and connection as the outbox SQL.
  // This avoids ORM scoping/paranoid/model registration differences while
  // retaining a strict active, non-deleted registered-user check.
  const userId = checkedAlertUserId(row);
  const users = await users_service_db.query<AlertUser>(
    `SELECT id, email, role, "firstName", "lastName",
            "isVerified", "registerMethod", "verifiedAt"
       FROM public.users
      WHERE id = CAST(:userId AS uuid)
        AND "deletedAt" IS NULL
      LIMIT 1`,
    {
      replacements: { userId },
      type: QueryTypes.SELECT,
    },
  );
  const user = users[0];
  if (!isEligibleAdminAlertUser(user) &&
      !(row.event_type === "name_change" && user?.role === "admin" && user.isVerified === true)) {
    throw new Error(
      user ? `Admin alert user has unexpected role: ${String(user.role)}`
           : `Admin alert user not found for outbox user ID: ${userId}`,
    );
  }
  const name = publicLeaderboardName(user.firstName, user.lastName);
  const timestamp = new Date(row.created_at).toISOString();
  let subject: string;
  let text: string;
  if (row.event_type === "registration") {
    if (!user.isVerified) throw new Error("Registration is not yet verified");
    const leaderboard = await UserLeaderboard.findOne({ where: { userId } });
    const leaderboardName = leaderboard?.username || name;
    subject = "Zabbot | New User Registered";
    text = [
      "A new user has registered on Zabbot.",
      `Name: ${name}`,
      `Leaderboard name: ${leaderboardName}`,
      `Email: ${user.email}`,
      `Method: ${user.registerMethod}`,
      `User ID: ${user.id}`,
      `Verified at: ${user.verifiedAt ? new Date(user.verifiedAt).toISOString() : timestamp}`,
    ].join("\n");
  } else if (row.event_type === "subscription") {
    if (!row.reference_id) throw new Error("Subscription event has no transaction ID");
    const txn = await Transactions.findByPk(row.reference_id);
    if (!txn || txn.userId !== user.id || !isNewCompletedCheckout(txn)) {
      throw new Error("Checkout does not represent a completed new subscription");
    }
    const expectedGateway = txn.planType === "lifetime"
      ? `lifetime:${txn.id}` : txn.gatewaySubscriptionId;
    if (!expectedGateway) throw new Error("Checkout missing gateway subscription linkage");
    const sub = await UserSubscriptions.findOne({
      where: { userId: user.id, planId: txn.planId, gatewaySubscriptionId: expectedGateway },
    });
    if (!sub) throw new Error("Matching subscription record not yet available");
    subject = "Zabbot | New Subscription";
    text = [
      "A new subscription has been confirmed on Zabbot.",
      `Name: ${name}`,
      `Email: ${user.email}`,
      `Plan: ${txn.planType}`,
      `Status: ${txn.status === "trialing" ? "Trial Started (not yet paid)" : "Payment Successful"}`,
      `Price: ${txn.currency} ${txn.amount}`,
      `Transaction ID: ${txn.id}`,
      `Stripe checkout: ${txn.gatewayTransactionId ?? "N/A"}`,
      `Recorded at (UTC): ${timestamp}`,
    ].join("\n");
  } else if (row.event_type === "name_change") {
    const before = row.payload?.oldName;
    const after = row.payload?.newName;
    if (typeof before !== "string" || typeof after !== "string" ||
        before === after || after.length > 500 || before.length > 500) {
      throw new Error("Invalid name change event snapshot");
    }
    const safe = (value: string) => value.replace(/[\\r\\n\\t]/g, " ");
    subject = "Zabbot | Leaderboard Name Changed";
    text = [
      "A Zabbot learner changed their public leaderboard name.",
      `Previous leaderboard name: ${safe(before)}`,
      `New leaderboard name: ${safe(after)}`,
      `Email: ${user.email}`,
      `User ID: ${user.id}`,
      `Recorded at (UTC): ${timestamp}`,
      "Review this name for appropriateness. Hide the user using leaderboard moderation if needed.",
    ].join("\\n");
  } else {
    throw new Error("Unknown admin alert event type");
  }
  if (!process.env.SENDGRID_FROM_EMAIL) {
    throw new Error("SENDGRID_FROM_EMAIL not configured");
  }
  await nodemailerService.sendEmailService({
    from: process.env.SENDGRID_FROM_EMAIL,
    to: RECIPIENT,
    subject,
    text,
  });
}

export async function processAdminAlertEmails(): Promise<void> {
  if (!flagEnabled()) return;
  let rows: AlertRow[];
  try {
    rows = await claimAlerts();
  } catch (error) {
    console.error("Admin alert outbox unavailable", error);
    return;
  }
  for (const row of rows) {
    try {
      await sendAlert(row);
      await users_service_db.query(
        `UPDATE public.zabbot_admin_email_outbox
            SET status = 'sent', delivered_at = now(), locked_at = NULL, last_error = NULL
          WHERE event_key = :eventKey AND status = 'processing'`,
        { replacements: { eventKey: row.event_key } },
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown delivery failure";
      console.error("Zabbot admin alert delivery failed", row.event_key, message);
      await users_service_db.query(
        `UPDATE public.zabbot_admin_email_outbox
            SET status = :status, locked_at = NULL,
                next_attempt_at = now() + CAST(:delaySeconds AS integer) * interval '1 second',
                last_error = :message
          WHERE event_key = :eventKey AND status = 'processing'`,
        {
          replacements: {
            eventKey: row.event_key,
            status: row.attempts >= MAX_ATTEMPTS ? "dead" : "pending",
            delaySeconds: retrySeconds(row.attempts),
            message: message.slice(0, 500),
          },
        },
      ).catch(err => console.error("Unable to record admin alert retry", err));
    }
  }
}

export function startAdminAlertEmailCron(): void {
  if (!flagEnabled()) return;
  cron.schedule("* * * * *", () => { void processAdminAlertEmails(); });
  console.log("Zabbot admin email outbox enabled: minutely delivery");
}
