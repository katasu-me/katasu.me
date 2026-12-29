/**
 * 新規登録を停止するかどうか（登録済みユーザーのログインには影響しない）
 *
 * ログインした時点でユーザー情報が保存されるため、同意画面（/auth/signup）と退会画面（/settings）の
 * どちらかでも使えない間はfalseに戻さない。画面が揃った後も、再開するかどうかは運営者が判断する。
 *
 * 停止前に作られた同意前のユーザーは、停止中も同意画面から登録を完了するか、設定画面から退会できる
 */
export const IS_SIGNUP_PAUSED = true;

/** 認証エラー画面（/auth/error）へ `?error=` で渡すコード */
export const SIGNUP_PAUSED_ERROR_CODE = "signup_paused";

export const SIGNUP_PAUSED_MESSAGE = "現在、新規登録を停止しています";
