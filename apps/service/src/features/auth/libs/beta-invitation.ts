/**
 * クローズドβの招待リストに載っているかを判定する
 *
 * @param email Googleから受け取った生のメールアドレス（照合にだけ使い、保存もログへの出力もしない）
 * @param allowedEmails カンマ区切りの招待リスト。空なら制限しない
 */
export function isInvitedToBeta(email: unknown, allowedEmails: string | undefined): boolean {
  if (!allowedEmails) {
    return true;
  }

  return (
    typeof email === "string" &&
    allowedEmails
      .split(",")
      .map((allowedEmail) => allowedEmail.trim().toLowerCase())
      .includes(email.trim().toLowerCase())
  );
}
