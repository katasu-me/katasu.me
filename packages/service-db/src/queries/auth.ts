import { and, eq, lt, notLike, sql } from "drizzle-orm";
import type { AnyD1Database } from "drizzle-orm/d1";
import { createDBActionError } from "../lib/error";
import { session, user, verification } from "../schema";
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

/**
 * 指定したドメイン以外のメールアドレスを持つユーザーを取得する
 * @param dbInstance D1インスタンス
 * @param domain 除外するドメイン
 * @param limit 取得する件数
 * @returns ユーザーIDとメールアドレス
 */
export async function fetchUserEmailsOutsideDomain(
  dbInstance: AnyD1Database,
  domain: string,
  limit: number,
): Promise<ActionResult<{ id: string; email: string }[]>> {
  try {
    const rows = await getDB(dbInstance)
      .select({ id: user.id, email: user.email })
      .from(user)
      .where(notLike(user.email, `%@${domain}`))
      .limit(limit);

    return { success: true, data: rows };
  } catch (error) {
    return createDBActionError("メールアドレスの取得に失敗しました", error);
  }
}

/**
 * メールアドレスをまとめて置き換える（1件でも失敗したら、渡した分はすべて元のまま残る）
 * @param dbInstance D1インスタンス
 * @param replacements 置き換える内容。取得後に値が変わっていた行は更新しない
 * @returns 置き換えた件数
 */
export async function replaceUserEmails(
  dbInstance: AnyD1Database,
  replacements: { id: string; from: string; to: string }[],
): Promise<ActionResult<number>> {
  try {
    const db = getDB(dbInstance);
    const [first, ...rest] = replacements.map(({ id, from, to }) =>
      db
        .update(user)
        // ユーザー自身の変更ではないため、更新日時は変えない
        .set({ email: to, updatedAt: sql`${user.updatedAt}` })
        .where(and(eq(user.id, id), eq(user.email, from))),
    );

    if (!first) {
      return { success: true, data: 0 };
    }

    const results = await db.batch([first, ...rest]);

    return { success: true, data: results.reduce((total, { meta }) => total + meta.changes, 0) };
  } catch (error) {
    return createDBActionError("メールアドレスの置き換えに失敗しました", error);
  }
}
