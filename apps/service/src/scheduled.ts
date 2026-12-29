import { cleanupExpiredAuthRecords } from "@/features/auth/libs/cleanup";
import { retryPendingAccountDeletions } from "@/features/settings/libs/account-deletion";

/**
 * 定期実行の処理をまとめて実行する（実行時刻はwrangler設定のcrons）
 *
 * 1つが失敗してもほかは最後まで実行し、失敗はCloudflareの実行履歴に残す
 */
export async function runScheduledJobs(): Promise<void> {
  const results = await Promise.allSettled([cleanupExpiredAuthRecords(), retryPendingAccountDeletions()]);
  const errors = results.flatMap((result) => (result.status === "rejected" ? [result.reason] : []));

  if (errors.length > 0) {
    throw errors.length === 1 ? errors[0] : new Error(errors.map(({ message }) => message).join(" / "));
  }
}
