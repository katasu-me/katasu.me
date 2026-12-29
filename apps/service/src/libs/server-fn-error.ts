import { stripQueryParams } from "@katasu.me/service-db";
import { ERROR_MESSAGE } from "@/constants/error";

type SchemaIssue = { message: string; path?: { key?: unknown }[] };

/**
 * スキーマ検証の失敗なら、その一覧を取り出す
 *
 * TanStack Startは検証エラーの一覧をJSONにしてErrorのメッセージへ入れる。一覧にはタイトルなどの入力値が含まれる
 */
function parseSchemaIssues(error: Error): SchemaIssue[] | undefined {
  if (!error.message.startsWith("[")) {
    return undefined;
  }

  try {
    const issues: unknown = JSON.parse(error.message);
    return Array.isArray(issues) && issues.every((issue) => typeof issue?.message === "string") ? issues : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Server Functionが投げたエラーから、入力値とSQLの引数を取り除く
 *
 * リダイレクトやnotFoundなど、Error以外はそのまま返す
 */
export function toSafeServerFnError(error: unknown): unknown {
  const issues = error instanceof Error ? parseSchemaIssues(error) : undefined;

  if (issues) {
    const paths = issues.map(({ path }) => path?.map(({ key }) => String(key)).join(".") || "(root)");
    return new Error(`${ERROR_MESSAGE.VALIDATION_FAILED} (${paths.join(", ")})`);
  }

  return stripQueryParams(error);
}
