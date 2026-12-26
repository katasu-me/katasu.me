import { env } from "cloudflare:workers";
import { deleteUser } from "@katasu.me/service-db";
import { createServerFn } from "@tanstack/react-start";
import * as v from "valibot";
import { ERROR_MESSAGE } from "@/constants/error";
import { destroySession, requireAuth } from "@/features/auth/libs/auth";
import { deleteUserCaches } from "@/libs/cache";
import { logError } from "@/libs/log-error";
import { deleteUserDataFromR2 } from "@/libs/r2";
import { deleteAccountSchema } from "../schemas/delete-account";

export type DeleteAccountResult =
  | {
      success: true;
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

    try {
      await deleteUserDataFromR2(env.IMAGES_R2_BUCKET, userId);

      const deleteResult = await deleteUser(env.DB, userId);

      if (!deleteResult.success) {
        logError("[settings] ユーザー削除に失敗しました:", deleteResult.error);

        return {
          success: false,
          error: "アカウントの削除に失敗しました",
        };
      }
    } catch (error) {
      logError("[settings] アカウント削除中にエラーが発生しました:", error);

      return {
        success: false,
        error: "アカウントの削除中にエラーが発生しました",
      };
    }

    // ユーザーは削除済みでやり直せないため、ここから先の失敗はログに残して成功として扱う
    const cleanupResults = await Promise.allSettled([
      // 削除と並行して公開処理が置いた画像を回収する
      deleteUserDataFromR2(env.IMAGES_R2_BUCKET, userId),
      deleteUserCaches(env.CACHE_KV, userId),
      destroySession(auth),
    ]);

    for (const result of cleanupResults) {
      if (result.status === "rejected") {
        logError("[settings] アカウント削除後の後片付けに失敗しました:", result.reason);
      }
    }

    return {
      success: true,
    };
  });
