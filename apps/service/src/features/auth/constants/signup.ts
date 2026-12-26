/**
 * 新規登録を停止するかどうか（登録済みユーザーのログインには影響しない）
 *
 * ログインした時点でユーザー情報が保存されるため、同意する画面と退会する画面が揃うまで新規の受け入れを止める。
 * falseに戻してよいのは、次の両方が使える状態になってから:
 * - 退会画面（/settings）
 * - 利用規約・プライバシーポリシーの同意画面（/auth/signup）。現在は準備中の表示のみ
 */
export const IS_SIGNUP_PAUSED = true;

/** 認証エラー画面（/auth/error）へ `?error=` で渡すコード */
export const SIGNUP_PAUSED_ERROR_CODE = "signup_paused";

export const SIGNUP_PAUSED_MESSAGE = "現在、新規登録を停止しています";
