/** 仮名のドメイン（配送されないことがRFC 6761で保証された `.invalid` を使い、誤送信を防ぐ） */
const PSEUDONYM_EMAIL_DOMAIN = "users.katasu.invalid";

const PSEUDONYM_EMAIL_REGEX = new RegExp(`^google-[^@\\s]+@${PSEUDONYM_EMAIL_DOMAIN.replaceAll(".", "\\.")}$`);

/**
 * メールアドレスの代わりに保存する値を、GoogleのアカウントID（sub）から作る
 *
 * NOTE: 登録済みユーザーを一括で置き換えるSQL（service-dbの maintenance/pseudonymize-user-emails.sql）と同じ形にする
 */
export function toPseudonymousEmail(googleSub: string): string {
  return `google-${googleSub}@${PSEUDONYM_EMAIL_DOMAIN}`;
}

/** 仮名ではないメールアドレスの保存を止める（値はエラーに含めない） */
export function assertPseudonymousEmail(email: string): void {
  if (!PSEUDONYM_EMAIL_REGEX.test(email)) {
    throw new Error("仮名化されていないメールアドレスは保存できません");
  }
}
