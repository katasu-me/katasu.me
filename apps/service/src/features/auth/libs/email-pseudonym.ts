/** 仮名メールアドレスのドメイン（配送されないことがRFC 6761で保証された `.invalid` を使い、誤送信を防ぐ） */
export const PSEUDONYM_EMAIL_DOMAIN = "users.katasu.invalid";

const PSEUDONYM_EMAIL_REGEX = new RegExp(`^[0-9a-f]{64}@${PSEUDONYM_EMAIL_DOMAIN.replaceAll(".", "\\.")}$`);

/** HKDFの用途の識別子。変えると、同じメールアドレスでも別の仮名になる */
const KEY_PURPOSE = "katasu.me:email-pseudonym:v1";

const encoder = new TextEncoder();

/** 認証用のsecretから、仮名化だけに使う鍵を導出する */
async function deriveKey(secret: string): Promise<CryptoKey> {
  // 空のままだと、誰でも計算できる仮名になる
  if (!secret) {
    throw new Error("メールアドレスの仮名化に使うsecretが設定されていません");
  }

  const baseKey = await crypto.subtle.importKey("raw", encoder.encode(secret), "HKDF", false, ["deriveKey"]);

  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: encoder.encode(KEY_PURPOSE) },
    baseKey,
    { name: "HMAC", hash: "SHA-256", length: 256 },
    false,
    ["sign"],
  );
}

/**
 * メールアドレスを、同じアドレスなら常に同じ値になる仮名へ変換する
 *
 * NOTE: secretを知っている人は、手元のメールアドレスが登録済みかどうかを照合できる（匿名化ではない）
 */
export async function pseudonymizeEmail(email: string, secret: string): Promise<string> {
  const key = await deriveKey(secret);
  const digest = await crypto.subtle.sign("HMAC", key, encoder.encode(email.trim().toLowerCase()));

  return `${Buffer.from(digest).toString("hex")}@${PSEUDONYM_EMAIL_DOMAIN}`;
}

/** 仮名ではないメールアドレスの保存を止める（値はエラーに含めない） */
export function assertPseudonymousEmail(email: string): void {
  if (!PSEUDONYM_EMAIL_REGEX.test(email)) {
    throw new Error("仮名化されていないメールアドレスは保存できません");
  }
}
