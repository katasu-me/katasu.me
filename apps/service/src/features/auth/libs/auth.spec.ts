// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CLIENT_IP,
  CLIENT_USER_AGENT,
  createAuthRequest,
  GOOGLE_ACCESS_TOKEN,
  GOOGLE_REFRESH_TOKEN,
  loginWithGoogle,
  toCookieHeader,
} from "../../../../test/google-login";
import { createUser, queryRows, setupPlatform } from "../../../../test/platform";
import { runInRequest } from "../../../../test/server-fn";
import { destroySession, getAuth, requireAuth } from "./auth";

const signup = vi.hoisted(() => ({ isPaused: true }));

vi.mock("../constants/signup", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../constants/signup")>()),
  get IS_SIGNUP_PAUSED() {
    return signup.isPaused;
  },
}));

setupPlatform();

const EMPTY_TOKENS = {
  accessToken: null,
  refreshToken: null,
  idToken: null,
  accessTokenExpiresAt: null,
  refreshTokenExpiresAt: null,
};

const selectTokens = (userId: string) =>
  queryRows(
    "SELECT accessToken, refreshToken, idToken, accessTokenExpiresAt, refreshTokenExpiresAt FROM account WHERE userId = ?",
    userId,
  );

const selectSessions = (userId: string) => queryRows("SELECT * FROM session WHERE userId = ?", userId);

/** この変更より前に登録され、トークンが保存されたままのユーザー */
async function createExistingUser(id: string) {
  await createUser(id);
  await queryRows(
    `INSERT INTO account (id, userId, accountId, providerId, accessToken, refreshToken, idToken, accessTokenExpiresAt, refreshTokenExpiresAt)
     VALUES (?, ?, ?, 'google', 'old-access', 'old-refresh', 'old-id', 1, 1)`,
    `account-${id}`,
    id,
    `google-${id}`,
  );

  return { sub: `google-${id}`, email: `${id}@example.com` };
}

describe("getAuth", () => {
  beforeEach(() => {
    signup.isPaused = true;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("新規登録の停止中は、ユーザー情報を何も保存せず停止中のエラーへ移動する", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    const { location, cookie } = await loginWithGoogle(getAuth(), { sub: "new", email: "new@example.com" });

    expect(location).toMatch(/^\/auth\/error\?error=signup_paused&/);
    expect(cookie).not.toContain("session_token");
    expect(await queryRows("SELECT * FROM user WHERE email = 'new@example.com'")).toEqual([]);
    expect(await queryRows("SELECT * FROM account WHERE accountId = 'new'")).toEqual([]);
  });

  it("新規登録の停止中でも登録済みユーザーはログインでき、保存済みのトークンも書き戻されず消える", async () => {
    const profile = await createExistingUser("existing");

    for (let i = 0; i < 2; i++) {
      const { location, cookie } = await loginWithGoogle(getAuth(), profile);

      expect(location).toBe("/api/auth/redirect");
      expect(cookie).toContain("session_token");
      expect(await selectTokens("existing")).toEqual([EMPTY_TOKENS]);
    }

    expect(await selectSessions("existing")).toHaveLength(2);
  });

  it("保存済みのトークンを一括で消した後のユーザーも、これまで通りログインでき、トークンは空のまま", async () => {
    const profile = await createExistingUser("cleared");
    await queryRows(
      `UPDATE account SET accessToken = NULL, refreshToken = NULL, idToken = NULL,
        accessTokenExpiresAt = NULL, refreshTokenExpiresAt = NULL WHERE userId = 'cleared'`,
    );
    expect(await selectTokens("cleared")).toEqual([EMPTY_TOKENS]);

    for (let i = 0; i < 3; i++) {
      const { location, cookie } = await loginWithGoogle(getAuth(), profile);
      const response = await getAuth().handler(createAuthRequest("/get-session", { cookie }));

      expect(location).toBe("/api/auth/redirect");
      expect(await response.json()).toMatchObject({ user: { id: "cleared" } });
      expect(await selectTokens("cleared")).toEqual([EMPTY_TOKENS]);
    }

    expect(await queryRows("SELECT id FROM user WHERE email = ?", profile.email)).toEqual([{ id: "cleared" }]);
  });

  it("新規登録の再開後も、トークンと接続元の情報を保存せずに登録できる", async () => {
    signup.isPaused = false;

    const { location } = await loginWithGoogle(getAuth(), { sub: "reopened", email: "reopened@example.com" });

    expect(location).toBe("/auth/signup");

    const [user] = await queryRows<{ id: string; name: string; image: null }>(
      "SELECT id, name, image FROM user WHERE email = 'reopened@example.com'",
    );
    expect(user).toMatchObject({ name: "", image: null });
    expect(await selectTokens(user.id)).toEqual([EMPTY_TOKENS]);
    expect(await selectSessions(user.id)).toMatchObject([{ ipAddress: null, userAgent: null }]);
  });

  it("セッションの作成時も更新時も、IPアドレスとUser-Agentを保存しない", async () => {
    const profile = await createExistingUser("session");
    const { cookie } = await loginWithGoogle(getAuth(), profile);

    expect(await selectSessions("session")).toMatchObject([{ ipAddress: null, userAgent: null }]);

    // 以前のセッションに残っている値も、期限の更新が起きる状態にしてから参照すると消える
    const nearExpiry = Math.floor(Date.now() / 1000) + 60 * 60;
    await queryRows(
      "UPDATE session SET ipAddress = ?, userAgent = ?, expiresAt = ? WHERE userId = 'session'",
      CLIENT_IP,
      CLIENT_USER_AGENT,
      nearExpiry,
    );
    await getAuth().handler(createAuthRequest("/get-session", { cookie }));

    const [updated] = await selectSessions("session");
    expect(updated).toMatchObject({ ipAddress: null, userAgent: null });
    expect(updated.expiresAt).toBeGreaterThan(nearExpiry);
  });

  it("セッション情報をCookieに入れず、ログアウトした時点で古いCookieを使えなくする", async () => {
    const profile = await createExistingUser("logout");
    const { cookie, setCookies } = await loginWithGoogle(getAuth(), profile);

    expect(setCookies.join()).not.toContain("session_data");

    const authenticated = await runInRequest(cookie, requireAuth);
    expect(authenticated.result?.session.user.id).toBe("logout");
    expect(authenticated.setCookies.join()).not.toContain("session_data=ey");

    const signOutResponse = await getAuth().handler(createAuthRequest("/sign-out", { cookie, body: {} }));
    expect(signOutResponse.status).toBe(200);
    expect(toCookieHeader(signOutResponse.headers.getSetCookie())).not.toContain("session_token");
    expect(await selectSessions("logout")).toEqual([]);

    const rejected = await runInRequest(cookie, requireAuth);
    expect(rejected.result).toBeUndefined();
    expect(rejected.thrown).toMatchObject({ options: { to: "/" } });
  });

  it("サーバー側でセッションを破棄できなくても、ブラウザのセッションCookieは期限切れにする", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { cookie, setCookies: loginCookies } = await loginWithGoogle(getAuth(), await createExistingUser("stuck"));
    const auth = getAuth();
    const brokenAuth = {
      ...auth,
      api: { ...auth.api, signOut: () => Promise.reject(new Error("unavailable")) },
    } as unknown as typeof auth;

    const { thrown, setCookies } = await runInRequest(cookie, () => destroySession(brokenAuth));

    expect(thrown).toBeUndefined();
    const [name] = loginCookies.find((value) => value.includes("session_token="))?.split("=") ?? [];
    expect(setCookies).toEqual([expect.stringMatching(new RegExp(`^${name}=;.*Max-Age=0.*Path=/`))]);
  });

  it("DBエラーが起きても、メールアドレスやトークンをログに出さない", async () => {
    const logs: unknown[][] = [];
    for (const method of ["error", "warn", "log"] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => logs.push(args));
    }

    const profile = await createExistingUser("dberror");
    const { cookie } = await loginWithGoogle(getAuth(), profile);

    await queryRows("ALTER TABLE session RENAME TO session_broken");
    await queryRows("ALTER TABLE account RENAME TO account_broken");

    try {
      await loginWithGoogle(getAuth(), profile);
      await getAuth().handler(createAuthRequest("/get-session", { cookie }));

      // ログイン開始時の失敗は、Better Authのloggerを通らずに内部のルーターが直接出力する
      await queryRows("ALTER TABLE verification RENAME TO verification_broken");
      await getAuth().handler(createAuthRequest("/sign-in/social", { body: { provider: "google" } }));
    } finally {
      await queryRows("ALTER TABLE verification_broken RENAME TO verification");
      await queryRows("ALTER TABLE session_broken RENAME TO session");
      await queryRows("ALTER TABLE account_broken RENAME TO account");
    }

    const output = logs.map((args) => args.map((arg) => (arg instanceof Error ? inspectError(arg) : arg)).join(" "));
    const sessionToken = decodeURIComponent(cookie).match(/session_token=([^.]+)/)?.[1] ?? "";

    // 原因の調査に必要な情報は残る
    expect(output.join("\n")).toContain("no such table");
    expect(sessionToken).toHaveLength(32);

    for (const secret of [
      profile.email,
      profile.sub,
      sessionToken,
      GOOGLE_ACCESS_TOKEN,
      GOOGLE_REFRESH_TOKEN,
      CLIENT_IP,
      "codeVerifier",
    ]) {
      expect(output.join("\n")).not.toContain(secret);
    }
  });
});

function inspectError(error: Error): string {
  return [error.message, error.stack, JSON.stringify(error), error.cause && inspectError(error.cause as Error)].join(
    "\n",
  );
}
