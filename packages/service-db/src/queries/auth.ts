import { lt } from "drizzle-orm";
import type { AnyD1Database } from "drizzle-orm/d1";
import { createDBActionError } from "../lib/error";
import { session, verification } from "../schema";
import type { ActionResult } from "../types/error";
import { getDB } from "./db";

export type DeletedAuthRecordCount = {
  sessions: number;
  verifications: number;
};

/**
 * 期限切れのセッションと認証用の一時データを削除する
 *
 * expiresAtは秒単位で保存されるため、期限と同じ秒の行は有効とみなして残す（次回の実行で消える）
 *
 * @param dbInstance D1インスタンス
 * @param now 基準日時
 * @returns 削除した件数
 */
export async function deleteExpiredAuthRecords(
  dbInstance: AnyD1Database,
  now: Date,
): Promise<ActionResult<DeletedAuthRecordCount>> {
  try {
    const db = getDB(dbInstance);

    const [sessionResult, verificationResult] = await db.batch([
      db.delete(session).where(lt(session.expiresAt, now)),
      db.delete(verification).where(lt(verification.expiresAt, now)),
    ]);

    return {
      success: true,
      data: {
        sessions: sessionResult.meta.changes,
        verifications: verificationResult.meta.changes,
      },
    };
  } catch (error) {
    return createDBActionError("期限切れの認証データの削除に失敗しました", error);
  }
}
