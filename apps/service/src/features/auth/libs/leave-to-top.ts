/**
 * ログアウト・退会の後にトップへ移動する
 *
 * ログイン中に取得したデータをブラウザに残さないよう、ページごと読み込み直す
 */
export function leaveToTop(): void {
  window.location.replace("/");
}
