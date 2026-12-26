import { type DBActionError, redactText, toLoggableError } from "@katasu.me/service-db";

function isDBActionError(error: unknown): error is DBActionError {
  return typeof error === "object" && error !== null && !(error instanceof Error) && "message" in error;
}

/**
 * エラーを個人情報や秘密を含まない形でログに残す
 *
 * SQLの引数や入力値が混ざらないよう、サーバー側のエラーログは必ずこの関数を通す
 *
 * @param message どの処理で失敗したか（ユーザーが入力した値は含めない）
 * @param error 発生したエラー（service-dbのエラー結果もそのまま渡せる）
 */
export function logError(message: string, error?: unknown): void {
  if (error === undefined) {
    console.error(message);
    return;
  }

  // Workers Logsはネストが深いオブジェクトを省略するため、1行のJSONにして残す
  const cause = isDBActionError(error) ? (error.rawError ?? new Error(error.message)) : error;
  console.error(message, JSON.stringify(toLoggableError(cause)));
}

/**
 * Better Auth用のログ出力
 *
 * 標準のロガーはエラーをそのまま出力し、メールアドレスやトークンがSQLの引数として残るため差し替える。
 * 型の上ではmessageは文字列だが、実際にはErrorがそのまま渡されることがある
 */
export function logAuthMessage(level: "debug" | "info" | "warn" | "error", message: unknown, ...args: unknown[]): void {
  const isText = typeof message === "string";
  const text = isText ? `[better-auth] ${redactText(message)}` : "[better-auth]";
  const error = [message, ...args].find((value) => value instanceof Error) ?? (isText ? undefined : message);
  const details = error === undefined ? [] : [JSON.stringify(toLoggableError(error))];

  if (level === "error" || level === "warn") {
    console[level](text, ...details);
  } else {
    console.log(text, ...details);
  }
}
