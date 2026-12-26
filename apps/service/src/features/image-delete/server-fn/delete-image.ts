import { env } from "cloudflare:workers";
import { deleteImage } from "@katasu.me/service-db";
import { createServerFn } from "@tanstack/react-start";
import { object, string } from "valibot";
import { ERROR_MESSAGE } from "@/constants/error";
import { requireAuth } from "@/features/auth/libs/auth";
import { CACHE_KEYS, invalidateCaches } from "@/libs/cache";
import { logError } from "@/libs/log-error";
import { deleteImageFromR2, deleteOwnTempImage } from "@/libs/r2";

const IMAGE_FILE_DELETE_FAILED_MESSAGE = "画像ファイルの削除に失敗しました";

const DeleteImageInputSchema = object({
  imageId: string(),
});

type DeleteImageResult =
  | {
      success: true;
      redirectTo: string;
    }
  | {
      success: false;
      error: string;
    };

/**
 * 公開中の画像と、投稿処理を待っている一時画像を削除する
 *
 * 一時画像が残ると、削除した後に違反判定のため外部へ送信されてしまう
 */
async function tryDeleteImageFiles(userId: string, imageId: string): Promise<boolean> {
  try {
    await Promise.all([
      deleteImageFromR2(env.IMAGES_R2_BUCKET, userId, imageId),
      deleteOwnTempImage(env.TEMP_R2_BUCKET, imageId, userId),
    ]);
    return true;
  } catch (error) {
    logError("[delete] R2から画像を削除できませんでした:", error);
    return false;
  }
}

export const deleteImageFn = createServerFn({ method: "POST" })
  .validator(DeleteImageInputSchema)
  .handler(async ({ data }): Promise<DeleteImageResult> => {
    const { imageId } = data;
    const { session } = await requireAuth();
    const userId = session.user.id;

    try {
      const { success: rateLimitSuccess } = await env.ACTIONS_RATE_LIMITER.limit({
        key: `delete:${userId}`,
      });

      if (!rateLimitSuccess) {
        return {
          success: false,
          error: ERROR_MESSAGE.RATE_LIMIT_EXCEEDED,
        };
      }

      // 行を先に消すと、R2の削除に失敗したとき公開画像が残り、やり直しもできなくなるため、R2から先に削除する
      // どちらのバケットも認証済みのユーザーIDで対象を絞るので、他人の画像のIDを渡されても他人のファイルには触れない
      if (!(await tryDeleteImageFiles(userId, imageId))) {
        return {
          success: false,
          error: IMAGE_FILE_DELETE_FAILED_MESSAGE,
        };
      }

      // DBから画像を削除（失敗したら行が残るため、もう一度削除すればよい）
      // 行がすでにない場合も成功として扱う（前回の失敗のやり直しを完了させ、他人の画像の有無も区別しないため）
      const deleteResult = await deleteImage(env.DB, imageId, userId);

      if (!deleteResult.success) {
        logError("[delete] DBから画像を削除できませんでした:", deleteResult.error);
        return {
          success: false,
          error: deleteResult.error.message,
        };
      }

      // タグ一覧のKVキャッシュを無効化
      await invalidateCaches(env.CACHE_KV, [CACHE_KEYS.userTagsByUsage(userId), CACHE_KEYS.userTagsByName(userId)]);

      // 削除と並行して公開処理が置いた画像を回収する（行がなくてもR2は消せるため、失敗してもやり直せる）
      if (!(await tryDeleteImageFiles(userId, imageId))) {
        return {
          success: false,
          error: IMAGE_FILE_DELETE_FAILED_MESSAGE,
        };
      }

      return {
        success: true,
        redirectTo: `/user/${userId}`,
      };
    } catch (error) {
      logError("[delete] 画像の削除に失敗しました:", error);

      return {
        success: false,
        error: "画像の削除に失敗しました",
      };
    }
  });
