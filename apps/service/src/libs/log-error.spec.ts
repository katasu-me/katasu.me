import { createDBActionError } from "@katasu.me/service-db";
import { DrizzleQueryError } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { logAuthMessage, logError } from "./log-error";
import { toSafeServerFnError } from "./server-fn-error";

const createUniqueError = () =>
  new DrizzleQueryError(
    'update "user" set "customUrl" = ? where "user"."id" = ?',
    ["secret-url", "user-1"],
    new Error("D1_ERROR: UNIQUE constraint failed: user.customUrl: SQLITE_CONSTRAINT"),
  );

describe("logError", () => {
  const consoleError = vi.spyOn(console, "error");

  beforeEach(() => {
    consoleError.mockReset().mockImplementation(() => {});
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  const getOutput = () => consoleError.mock.calls.flat().join(" ");

  it.each([
    ["例外", createUniqueError()],
    ["service-dbのエラー結果", (createDBActionError("更新に失敗", createUniqueError()) as { error: object }).error],
  ])("%sから、SQLの引数を除いて、処理名・SQL・制約名・エラーコード・発生位置を残す", (_, error) => {
    logError("[settings] 更新に失敗しました:", error);

    const output = getOutput();
    expect(output).not.toContain("secret-url");
    expect(output).not.toContain("user-1");
    expect(output).toContain("[settings] 更新に失敗しました:");
    expect(output).toContain('update \\"user\\" set \\"customUrl\\" = ?');
    expect(output).toContain("UNIQUE constraint failed: user.customUrl");
    expect(output).toContain("SQLITE_CONSTRAINT");
    expect(output).toContain("log-error.spec.ts:");
  });

  it("DBが値をエラー文に含めた場合は、エラーコードだけを残す", () => {
    logError("失敗:", new Error("D1_TYPE_ERROR: Type 'object' not supported for value 'secret-title'"));

    expect(getOutput()).not.toContain("secret-title");
    expect(getOutput()).toContain("D1_TYPE_ERROR");
  });

  it("一般のエラーは原因が分かる文を残し、メールアドレス・URLのクエリ・トークンだけを伏せる", () => {
    const token = "a1B2".repeat(12);
    logError("失敗:", new Error(`503 from https://example.com/api?q=secret for me@example.com with ${token}`));

    expect(getOutput()).toContain("503 from https://example.com/api?[redacted] for [email] with [token]");
    expect(getOutput()).not.toMatch(/secret|me@example|a1B2/);
  });

  it("相対URLのクエリとセッショントークンも伏せ、調査に使うR2のキーは残す", () => {
    const sessionToken = "aB3dE6gH".repeat(4);
    const avatarKey = "avatars/V1StGXR8_Z5jdHi6B-myT.webp";
    logError("失敗:", new Error(`GET /auth/callback?code=secret for ${sessionToken} (${avatarKey})`));

    expect(getOutput()).toContain(`GET /auth/callback?[redacted] for [token] (${avatarKey})`);
  });

  it("外部から長い文字列を送られても、ログの整形で処理が止まらない", () => {
    const startedAt = performance.now();
    logError("失敗:", new Error("http://".repeat(200_000)));
    logError("失敗:", new Error("a".repeat(1_000_000)));

    expect(performance.now() - startedAt).toBeLessThan(1000);
  });

  it("JSONの解析エラーに含まれる入力の断片を残さない", () => {
    try {
      JSON.parse("secret-name");
    } catch (error) {
      logError("失敗:", error);
    }

    expect(getOutput()).toContain("SyntaxError");
    expect(getOutput()).not.toContain("secret-name".slice(0, 6));
  });
});

describe("logAuthMessage", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(["error", "warn"] as const)(
    "メッセージの代わりに例外が渡されても落ちず、引数を除いて原因を残す(%s)",
    (level) => {
      logAuthMessage(level, createUniqueError());

      const output = vi.mocked(console[level]).mock.calls.flat().join(" ");
      expect(output).toContain("[better-auth]");
      expect(output).toContain("UNIQUE constraint failed: user.customUrl");
      expect(output).not.toContain("secret-url");
    },
  );

  it.each([[undefined], [null], [{ token: "secret" }]])(
    "文字列でも例外でもない値(%o)でも落ちず、中身を出さない",
    (message) => {
      logAuthMessage("error", message);

      expect(console.error).toHaveBeenCalledOnce();
      expect(vi.mocked(console.error).mock.calls.flat().join(" ")).not.toContain("secret");
    },
  );
});

describe("toSafeServerFnError", () => {
  it("検証エラーから入力値を除き、どの項目が不正かだけを残す", () => {
    const issues = [{ message: "長すぎます", input: "secret-title", path: [{ key: "title", input: {} }] }];
    const error = toSafeServerFnError(new Error(JSON.stringify(issues))) as Error;

    expect(error.message).toContain("(title)");
    expect(error.message).not.toContain("secret-title");
  });

  it("画面に表示するためのエラーとリダイレクトは変えない", () => {
    const error = new Error("確認テキストが一致していません");
    const redirect = new Response(null, { status: 307 });

    expect(toSafeServerFnError(error)).toBe(error);
    expect(toSafeServerFnError(redirect)).toBe(redirect);
  });
});
