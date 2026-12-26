import { env } from "cloudflare:workers";
import { checkUserExists } from "@katasu.me/service-db";
import { nanoid } from "nanoid";
import { deleteUserCaches } from "@/libs/cache";
import { logError } from "@/libs/log-error";
import { deleteUserDataFromR2 } from "@/libs/r2";

const PENDING_KEY_PREFIX = "pending-account-deletion:";

/** 処理中の退会の目印を、定期実行が「中断された退会」と取り違えないための猶予 */
const IN_PROGRESS_GRACE_MS = 60 * 60 * 1000; // 1時間

type PendingDeletionMetadata = {
  userId: string;
  requestedAt: number;
};

/**
 * 退会の後片付けが終わっていないことを示す目印を残す
 *
 * アカウントが消えると本人はやり直せないため、消す前に残しておき、定期実行で回収できるようにする。
 * 期限を付けると回収前に手がかりが消えるため付けない（後片付けが終わった時点で消す）。
 * 同時に実行された退会が互いの目印を消さないよう、リクエストごとに別のキーにする
 *
 * @returns 目印のキー
 */
export async function markAccountDeletion(userId: string): Promise<string> {
  const key = `${PENDING_KEY_PREFIX}${userId}:${nanoid()}`;
  const metadata: PendingDeletionMetadata = { userId, requestedAt: Date.now() };

  await env.CACHE_KV.put(key, "", { metadata });

  return key;
}

/**
 * 目印を消す
 *
 * 消せなくても、定期実行が安全に片付けるため例外は投げない
 */
export async function clearAccountDeletionMark(key: string): Promise<void> {
  try {
    await env.CACHE_KV.delete(key);
  } catch (error) {
    logError("[account-deletion] 退会の目印を削除できませんでした（次の定期実行で片付けます）:", error);
  }
}

/**
 * 退会を取りやめたときに目印を消す
 *
 * 削除に失敗したように見えて実際には消えていた場合に備え、ユーザーが残っていると確認できたときだけ消す
 */
export async function cancelAccountDeletionMark(key: string, userId: string): Promise<void> {
  const result = await checkUserExists(env.DB, userId);

  if (result.success && result.data) {
    await clearAccountDeletionMark(key);
  }
}

/**
 * 削除済みのユーザーがR2とKVに残したデータを削除する（何度実行しても同じ結果になる）
 */
export async function deleteAccountLeftovers(userId: string): Promise<void> {
  // 片方が失敗しても、もう片方は最後まで実行する
  const results = await Promise.allSettled([
    deleteUserDataFromR2(env.IMAGES_R2_BUCKET, userId),
    deleteUserCaches(env.CACHE_KV, userId),
  ]);

  const failure = results.find((result) => result.status === "rejected");

  if (failure) {
    throw failure.reason;
  }
}

async function retryAccountDeletion(key: string, { userId, requestedAt }: PendingDeletionMetadata): Promise<void> {
  const result = await checkUserExists(env.DB, userId);

  if (!result.success) {
    throw result.error.rawError ?? new Error(result.error.message);
  }

  if (!result.data) {
    await deleteAccountLeftovers(userId);
    await env.CACHE_KV.delete(key);
    return;
  }

  // ユーザーが残っているなら退会は成立していないので、データには触れず目印だけを片付ける
  if (Date.now() - requestedAt > IN_PROGRESS_GRACE_MS) {
    await env.CACHE_KV.delete(key);
  }
}

/**
 * 後片付けが終わっていない退会を回収する（定期実行用）
 *
 * 失敗した分は目印が残り、次回の実行で再試行される
 */
export async function retryPendingAccountDeletions(): Promise<void> {
  let failedCount = 0;
  let cursor: string | undefined;

  do {
    const page = await env.CACHE_KV.list<PendingDeletionMetadata>({ prefix: PENDING_KEY_PREFIX, cursor });

    for (const { name, metadata } of page.keys) {
      try {
        if (!metadata) {
          throw new Error("退会の目印にメタデータがありません");
        }

        await retryAccountDeletion(name, metadata);
      } catch (error) {
        // 1人分の失敗で、ほかのユーザーの回収を止めない
        failedCount++;
        logError("[account-deletion] 退会の後片付けに失敗しました（次の定期実行で再試行します）:", error);
      }
    }

    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);

  // Cloudflareの実行履歴に失敗として残す
  if (failedCount > 0) {
    throw new Error(`退会の後片付けに失敗しました: ${failedCount}件`);
  }
}
