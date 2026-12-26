import { env } from "cloudflare:workers";
import { fetchUserEmailsOutsideDomain, replaceUserEmails } from "@katasu.me/service-db";
import { PSEUDONYM_EMAIL_DOMAIN, pseudonymizeEmail } from "./email-pseudonym";

const BATCH_SIZE = 100;

/**
 * 保存済みの生のメールアドレスを、すべて仮名へ置き換える（一度きりの移行用。元には戻せない）
 *
 * 途中で失敗しても、もう一度実行すれば残りだけを変換する。
 *
 * NOTE: 試作のためどこからも呼び出していない
 *
 * @returns 変換した件数
 */
export async function pseudonymizeStoredEmails(): Promise<number> {
  let convertedCount = 0;

  while (true) {
    const result = await fetchUserEmailsOutsideDomain(env.DB, PSEUDONYM_EMAIL_DOMAIN, BATCH_SIZE);

    if (!result.success) {
      throw result.error.rawError ?? new Error(result.error.message);
    }

    if (result.data.length === 0) {
      return convertedCount;
    }

    const replacements = await Promise.all(
      result.data.map(async ({ id, email }) => ({
        id,
        from: email,
        to: await pseudonymizeEmail(email, env.BETTER_AUTH_SECRET),
      })),
    );

    const replaceResult = await replaceUserEmails(env.DB, replacements);

    if (!replaceResult.success) {
      throw replaceResult.error.rawError ?? new Error(replaceResult.error.message);
    }

    convertedCount += replaceResult.data;
  }
}
