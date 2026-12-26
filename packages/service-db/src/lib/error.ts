import type { ActionResult } from "../types/error";

/** ログに残してよい形へ整えたエラー */
export type LoggableError = {
  name: string;
  message: string;
  /** SQLiteなどのエラーコード */
  code?: string;
  /** 呼び出し位置（メッセージを含まない） */
  stack?: string[];
  cause?: LoggableError;
};

const MAX_MESSAGE_LENGTH = 300;
const MAX_STACK_FRAMES = 8;
const MAX_CAUSE_DEPTH = 3;

/** 前後を気にせず1回の走査で切り出せる区切り方にする（長い入力で処理時間が跳ね上がるのを防ぐため） */
const URL_CANDIDATE_REGEX = /[^\s"'<>]+/g;
const EMAIL_CANDIDATE_REGEX = /[^\s"'<>(),;:=]+/g;
/** トークンやBase64など、IDより十分に長い連続した文字列（nanoidは21文字） */
const LONG_TOKEN_REGEX = /[A-Za-z0-9_+/=.-]{40,}/g;
/** セッショントークン（英数字だけの32文字）。R2のキーなどを巻き込まないよう、記号を含む文字列とは長さの基準を分ける */
const ALPHANUMERIC_TOKEN_REGEX = /[A-Za-z0-9]{32,}/g;

/** 値を含まず、テーブル名・列名・エラーコードだけが入るDBエラーの断片 */
const DB_ERROR_PATTERNS = [
  /\b(?:UNIQUE|NOT NULL|CHECK|FOREIGN KEY) constraint failed(?:: [\w]+(?:\.[\w]+)?(?:, [\w]+(?:\.[\w]+)?)*)?/,
  /\bno such (?:table|column): [\w.]+/,
  /\bdatabase is locked\b/,
  /\btoo many SQL variables\b/,
];
const DB_ERROR_CODE_REGEX = /\b(?:SQLITE_[A-Z_]+|D1_[A-Z_]*ERROR)\b/g;

function redactUrlQuery(text: string): string {
  // 「/path?query」のような相対URLも対象にする
  const pathIndex = text.indexOf("/");
  const queryIndex = pathIndex === -1 ? -1 : text.slice(pathIndex).search(/[?#]/);

  return queryIndex === -1 ? text : `${text.slice(0, pathIndex + queryIndex)}?[redacted]`;
}

function redactEmail(text: string): string {
  const atIndex = text.indexOf("@", 1);
  const hasDomain = atIndex !== -1 && text.indexOf(".", atIndex + 2) !== -1;

  return hasDomain ? "[email]" : text;
}

/**
 * 文字列からメールアドレス・URLのクエリ・長いトークンを伏せる
 */
export function redactText(text: string): string {
  const redacted = text
    .replace(URL_CANDIDATE_REGEX, redactUrlQuery)
    .replace(EMAIL_CANDIDATE_REGEX, redactEmail)
    .replace(LONG_TOKEN_REGEX, "[token]")
    .replace(ALPHANUMERIC_TOKEN_REGEX, "[token]");

  return redacted.length > MAX_MESSAGE_LENGTH ? `${redacted.slice(0, MAX_MESSAGE_LENGTH)}…` : redacted;
}

function getStackFrames(error: Error): string[] | undefined {
  // stackの先頭にはメッセージ（SQL引数や入力値を含みうる）が入るため、位置情報の行だけを残す
  const frames = error.stack
    ?.split("\n")
    .map((line) => line.trim())
    .filter((line) => /^at .+:\d+:\d+\)?$/.test(line))
    .slice(0, MAX_STACK_FRAMES);

  return frames && frames.length > 0 ? frames : undefined;
}

/**
 * DBエラーのメッセージから、値を含まない部分だけを取り出す
 */
function describeDBMessage(message: string): { message: string; code?: string } {
  const detail = DB_ERROR_PATTERNS.map((pattern) => message.match(pattern)?.[0]).find(Boolean);
  const codes = [...new Set(message.match(DB_ERROR_CODE_REGEX))];

  return {
    message: detail ?? "DBエラー（詳細は値を含む可能性があるため省略）",
    code: codes.length > 0 ? codes.join(",") : undefined,
  };
}

function getErrorCode(error: Error): string | undefined {
  return "code" in error && typeof error.code === "string" && /^[A-Z0-9_,]{1,80}$/.test(error.code)
    ? error.code
    : undefined;
}

function isQueryError(error: Error): error is Error & { query: string } {
  return "query" in error && typeof error.query === "string" && "params" in error;
}

/**
 * エラーを、個人情報や秘密を含まないログ用の値に変換する
 *
 * DrizzleのエラーはSQLの引数（表示名・タイトル・メールアドレスなど）をメッセージに含むため、
 * プレースホルダーのままのSQLと、DBのエラーコード・制約名だけを残す
 */
export function toLoggableError(error: unknown, depth = 0): LoggableError {
  if (!(error instanceof Error)) {
    return {
      name: typeof error,
      message: typeof error === "string" ? redactText(error) : "Error以外の値が投げられました",
    };
  }

  const { cause } = error;
  const base = {
    name: error.name,
    code: getErrorCode(error),
    stack: getStackFrames(error),
    cause: cause !== undefined && depth < MAX_CAUSE_DEPTH ? toLoggableError(cause, depth + 1) : undefined,
  };

  if (isQueryError(error)) {
    return { ...base, message: `Failed query: ${error.query}` };
  }

  // JSONの解析エラーは入力の一部をメッセージに含む
  if (error instanceof SyntaxError) {
    return { ...base, message: "構文エラー（入力を含む可能性があるため省略）" };
  }

  if (/\b(?:SQLITE_|D1_)/.test(error.message)) {
    return { ...base, ...describeDBMessage(error.message) };
  }

  return { ...base, message: redactText(error.message) };
}

/**
 * 投げ直しや受け渡しに使える、個人情報を含まないErrorを作る
 */
export function toSafeError(error: unknown): Error {
  return restoreError(toLoggableError(error));
}

/**
 * SQLの引数を含むエラーなら、引数を除いたErrorに置き換える（それ以外はそのまま返す）
 */
export function stripQueryParams(error: unknown): unknown {
  return error instanceof Error && isQueryError(error) ? toSafeError(error) : error;
}

function restoreError({ name, message, code, stack, cause }: LoggableError): Error {
  const error = new Error(message, cause ? { cause: restoreError(cause) } : undefined);

  error.name = name;
  error.stack = [`${name}: ${message}`, ...(stack ?? [])].join("\n    ");

  return code ? Object.assign(error, { code }) : error;
}

export function createDBActionError<T = never>(message: string, error?: unknown): ActionResult<T> {
  return {
    success: false,
    error: {
      message,
      rawError: error instanceof Error ? toSafeError(error) : undefined,
    },
  };
}
