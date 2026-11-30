export type AlertType = "registration" | "subscription";

export function alertEventKey(kind: AlertType, userId: string, referenceId?: string): string {
  if (!userId) throw new Error("Missing user ID");
  if (kind === "registration") return `registration:${userId}`;
  if (!referenceId) throw new Error("Missing checkout transaction ID");
  return `subscription:${referenceId}`;
}

export function retrySeconds(attempt: number): number {
  return Math.min(3600, 30 * Math.pow(2, Math.max(0, attempt - 1)));
}

export function isNewCompletedCheckout(transaction: {
  transactionType: string;
  status: string;
}): boolean {
  return transaction.transactionType === "subscription" &&
    (transaction.status === "trialing" || transaction.status === "success");
}
