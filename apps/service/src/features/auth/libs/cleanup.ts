import { env } from "cloudflare:workers";
import { deleteExpiredAuthRecords } from "@katasu.me/service-db";
import { logError } from "@/libs/log-error";

/**
 * 期限切れのセッションと認証用の一時データを削除する（定期実行用）
 *
 * 失敗しても対象の行は残り、次回の実行でまとめて削除される
 */
export async function cleanupExpiredAuthRecords(): Promise<void> {
  const result = await deleteExpiredAuthRecords(env.DB, new Date());

  if (!result.success) {
    logError("[cleanup] 期限切れの認証データを削除できませんでした:", result.error);

    // Cloudflareの実行履歴に失敗として残す
    throw new Error(result.error.message);
  }

  console.log(
    `[cleanup] 期限切れの認証データを削除しました: session=${result.data.sessions}, verification=${result.data.verifications}`,
  );
}
