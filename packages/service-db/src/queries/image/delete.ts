import { and, eq, exists, inArray, isNull, ne, notExists } from "drizzle-orm";
import type { AnyD1Database } from "drizzle-orm/d1";
import { createDBActionError } from "../../lib/error";
import { image, imageTag, tag } from "../../schema";
import type { ActionResult } from "../../types/error";
import { getDB } from "../db";

/**
 * 画像を削除する
 *
 * この画像だけで使われていたタグも一緒に削除する。ただし運営が非表示にしたタグ（hiddenAtあり）は、
 * 同じ名前で作り直すと非表示が解除されてしまうため残す（退会時にはユーザーごと削除される）
 *
 * 何度実行しても同じ結果になる。対象がない場合も成功を返し、他人の画像かどうかは区別しない
 *
 * @param dbInstance D1インスタンス
 * @param imageId 画像ID
 * @param userId ユーザーID
 * @returns 削除結果
 */
export async function deleteImage(
  dbInstance: AnyD1Database,
  imageId: string,
  userId: string,
): Promise<ActionResult<void>> {
  try {
    const db = getDB(dbInstance);

    // 画像を消すと関連付けも連動して消えるため、使われなくなるタグを先に消す（batchは1トランザクションで実行される）
    await db.batch([
      db.delete(tag).where(
        and(
          eq(tag.userId, userId),
          isNull(tag.hiddenAt),
          inArray(
            tag.id,
            db
              .select({ tagId: imageTag.tagId })
              .from(imageTag)
              .where(
                and(
                  eq(imageTag.imageId, imageId),
                  exists(
                    db
                      .select({ id: image.id })
                      .from(image)
                      .where(and(eq(image.id, imageId), eq(image.userId, userId))),
                  ),
                ),
              ),
          ),
          notExists(
            db
              .select({ imageId: imageTag.imageId })
              .from(imageTag)
              .where(and(eq(imageTag.tagId, tag.id), ne(imageTag.imageId, imageId))),
          ),
        ),
      ),
      db.delete(image).where(and(eq(image.id, imageId), eq(image.userId, userId))),
    ]);

    return {
      success: true,
      data: undefined,
    };
  } catch (error) {
    return createDBActionError("画像の削除に失敗しました", error);
  }
}
