import { env } from "cloudflare:workers";
import { deleteUser } from "@katasu.me/service-db";
import { createServerFn } from "@tanstack/react-start";
import * as v from "valibot";
import { ERROR_MESSAGE } from "@/constants/error";
import { destroySession, requireAuth } from "@/features/auth/libs/auth";
import { logError } from "@/libs/log-error";
import { deleteUserDataFromR2 } from "@/libs/r2";
import {
  cancelAccountDeletionMark,
  clearAccountDeletionMark,
  deleteAccountLeftovers,
  markAccountDeletion,
} from "../libs/account-deletion";
import { deleteAccountSchema } from "../schemas/delete-account";

export type DeleteAccountResult =
  | {
      success: true;
      /** アカウントは削除済みで、残ったデータの削除を定期実行で再試行する状態 */
      isCleanupPending: boolean;
    }
  | {
      success: false;
      error: string;
    };

export const deleteAccountFn = createServerFn({ method: "POST" })
  .validator((data: FormData) => {
    const confirmation = data.get("confirmation");

    const payload = {
      confirmation,
    };

    const result = v.safeParse(deleteAccountSchema, payload);

    if (!result.success) {
      const firstError = result.issues[0]?.message ?? ERROR_MESSAGE.VALIDATION_FAILED;
      throw new Error(firstError);
    }

    return result.output;
  })
  .handler(async (): Promise<DeleteAccountResult> => {
    const { auth, session } = await requireAuth();
    const userId = session.user.id;

    const { success: rateLimitSuccess } = await env.ACTIONS_RATE_LIMITER.limit({
      key: `delete-account:${userId}`,
    });

    if (!rateLimitSuccess) {
      return {
        success: false,
        error: ERROR_MESSAGE.RATE_LIMIT_EXCEEDED,
      };
    }

    // 途中で止まっても残ったデータを回収できるよう、何かを消す前に目印を残す
    let mark: string;
    try {
      mark = await markAccountDeletion(userId);
    } catch (error) {
      logError("[settings] 退会の目印を保存できませんでした:", error);

      return {
        success: false,
        error: "アカウントの削除に失敗しました",
      };
    }

    try {
      await deleteUserDataFromR2(env.IMAGES_R2_BUCKET, userId);

      const deleteResult = await deleteUser(env.DB, userId);

      if (!deleteResult.success) {
        logError("[settings] ユーザー削除に失敗しました:", deleteResult.error);
        await cancelAccountDeletionMark(mark, userId);

        return {
          success: false,
          error: "アカウントの削除に失敗しました",
        };
      }
    } catch (error) {
      logError("[settings] アカウント削除中にエラーが発生しました:", error);
      await cancelAccountDeletionMark(mark, userId);

      return {
        success: false,
        error: "アカウントの削除中にエラーが発生しました",
      };
    }

    const [cleanupResult] = await Promise.allSettled([
      // 削除と並行して公開処理が置いた画像も、ここで回収する
      deleteAccountLeftovers(userId),
      destroySession(auth),
    ]);

    if (cleanupResult.status === "rejected") {
      logError(
        "[settings] アカウントは削除済みですが、残ったデータを削除できませんでした（定期実行で再試行します）:",
        cleanupResult.reason,
      );

      return {
        success: true,
        isCleanupPending: true,
      };
    }

    await clearAccountDeletionMark(mark);

    return {
      success: true,
      isCleanupPending: false,
    };
  });
