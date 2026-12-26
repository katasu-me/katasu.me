// @vitest-environment node
import { env } from "cloudflare:workers";
import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deleteAccountFn } from "@/features/settings/server-fn/delete-account";
import { createAuthRequest, linkWithGoogle, loginWithGoogle } from "../../../../test/google-login";
import { createUser, queryRows, setupPlatform, withEnv } from "../../../../test/platform";
import { runInRequest } from "../../../../test/server-fn";
import { getAuth } from "./auth";
import { assertPseudonymousEmail, PSEUDONYM_EMAIL_DOMAIN, pseudonymizeEmail } from "./email-pseudonym";
import { pseudonymizeStoredEmails } from "./email-pseudonym-migration";

const signup = vi.hoisted(() => ({ isPaused: true }));

vi.mock("../constants/signup", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../constants/signup")>()),
  get IS_SIGNUP_PAUSED() {
    return signup.isPaused;
  },
}));

vi.mock("@tanstack/react-start", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createServerFn: (await import("../../../../test/server-fn")).createServerFn,
}));

setupPlatform();

const PSEUDONYM_PATTERN = /^[0-9a-f]{64}@users\.katasu\.invalid$/;
const OTHER_SECRET = "other-secret-other-secret-other-secret";

type UserRow = { id: string; email: string; [column: string]: unknown };

const selectUsers = () => queryRows<UserRow>("SELECT * FROM user ORDER BY id");

const selectAccounts = () =>
  queryRows<{ userId: string; accountId: string }>("SELECT userId, accountId FROM account ORDER BY accountId");

const pseudonymOf = (email: string, secret = env.BETTER_AUTH_SECRET) => pseudonymizeEmail(email, secret);

/** 仮名化より前に登録され、生のメールアドレスが保存されているユーザー */
async function createRawEmailUser(id: string) {
  await createUser(id);
  await queryRows("UPDATE user SET updatedAt = 1 WHERE id = ?", id);
  await queryRows(
    "INSERT INTO account (id, userId, accountId, providerId) VALUES (?1, ?1, ?2, 'google')",
    id,
    `g-${id}`,
  );

  return { sub: `g-${id}`, email: `${id}@example.com` };
}

/** D1の全テーブルとKVの中身を、1つの文字列にまとめる */
async function dumpStorage(): Promise<string> {
  const tables = await queryRows<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'",
  );
  const rows = await Promise.all(tables.map(({ name }) => queryRows(`SELECT * FROM "${name}"`)));
  const { keys } = await env.CACHE_KV.list();
  const values = await Promise.all(keys.map(({ name }) => env.CACHE_KV.get(name)));

  return JSON.stringify([rows, keys, values]).toLowerCase();
}

const getSession = async (cookie: string) => {
  const response = await getAuth().handler(createAuthRequest("/get-session", { cookie }));
  return (await response.json()) as { user: UserRow } | null;
};

describe("メールアドレスの仮名化", () => {
  let logs: string[];

  beforeEach(async () => {
    signup.isPaused = true;
    await queryRows("DELETE FROM user");
    await queryRows("DELETE FROM verification");

    logs = [];
    for (const method of ["error", "warn", "log", "info", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => {
        logs.push(inspect(args, { depth: 10 }).toLowerCase());
      });
    }
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe("pseudonymizeEmail", () => {
    it("大文字小文字と前後の空白が違うだけなら同じ仮名、別のアドレスなら別の仮名になる", async () => {
      const pseudonym = await pseudonymOf("user@example.com");

      expect(pseudonym).toMatch(PSEUDONYM_PATTERN);
      expect(await pseudonymOf("  User@Example.COM ")).toBe(pseudonym);
      expect(await pseudonymOf("user2@example.com")).not.toBe(pseudonym);
      expect(await pseudonymOf("user@example.com", OTHER_SECRET)).not.toBe(pseudonym);
    });

    it("値が固定されている（鍵の導出方法を変えると、保存済みの仮名と一致しなくなるため）", async () => {
      expect(await pseudonymOf("user@example.com", "fixed-secret")).toMatchInlineSnapshot(
        `"cc9961f6f67406f1b54c46b7a06a2f7956cda71362eca23b3b57dc361f36157b@users.katasu.invalid"`,
      );
    });

    it("secretが空なら、推測できる仮名を作らずに失敗する", async () => {
      await expect(pseudonymOf("user@example.com", "")).rejects.toThrow("secretが設定されていません");
    });

    it("仮名ではない値の保存を、値を含まないエラーで止める", async () => {
      expect(() => assertPseudonymousEmail("user@example.com")).toThrow(
        /^仮名化されていないメールアドレスは保存できません$/,
      );
      expect(() => assertPseudonymousEmail(`user@${PSEUDONYM_EMAIL_DOMAIN}`)).toThrow();
      expect(await pseudonymOf("user@example.com").then(assertPseudonymousEmail)).toBeUndefined();
    });
  });

  describe("登録済みユーザー", () => {
    it("一括変換した後も、同じGoogleアカウントで何度でも同じユーザーにログインでき、仮名のまま変わらない", async () => {
      const profile = await createRawEmailUser("existing");
      const [before] = await selectUsers();
      expect(before.email).toBe(profile.email);

      expect(await pseudonymizeStoredEmails()).toBe(1);

      const expected = [{ ...before, email: await pseudonymOf(profile.email) }];
      expect(await selectUsers()).toEqual(expected);

      for (let i = 0; i < 3; i++) {
        const { location, cookie } = await loginWithGoogle(getAuth(), profile);

        expect(location).toBe("/api/auth/redirect");
        expect(await getSession(cookie)).toMatchObject({ user: { id: "existing", email: expected[0].email } });
        expect(await selectUsers()).toEqual(expected);
        expect(await selectAccounts()).toEqual([{ userId: "existing", accountId: profile.sub }]);
      }

      expect(await dumpStorage()).not.toContain(profile.email);
    });

    it("一括変換の前に発行されたセッションは、変換後もそのまま使える", async () => {
      const profile = await createRawEmailUser("signed-in");
      const { cookie } = await loginWithGoogle(getAuth(), profile);

      await pseudonymizeStoredEmails();

      expect(await getSession(cookie)).toMatchObject({
        user: { id: "signed-in", email: await pseudonymOf(profile.email) },
      });
    });

    it("一括変換の前でもログインでき、ログインだけでは生のメールアドレスは消えない", async () => {
      const profile = await createRawEmailUser("waiting");

      const { location } = await loginWithGoogle(getAuth(), profile);

      expect(location).toBe("/api/auth/redirect");
      expect(await selectUsers()).toMatchObject([{ id: "waiting", email: profile.email }]);
    });

    it("Google側でメールアドレスが変わっても、同じユーザーにログインでき、新しいアドレスは保存されない", async () => {
      const profile = await createRawEmailUser("renamed");
      await pseudonymizeStoredEmails();

      const { location } = await loginWithGoogle(getAuth(), { ...profile, email: "renamed-new@example.com" });

      expect(location).toBe("/api/auth/redirect");
      expect(await selectUsers()).toMatchObject([{ id: "renamed", email: await pseudonymOf(profile.email) }]);
      expect(await dumpStorage()).not.toContain("renamed-new@example.com");
    });
  });

  describe("一括変換", () => {
    it("変換済みの行には触れず、何度実行しても同じ結果になる", async () => {
      // 1回の取得件数（100件）を超える件数で、繰り返し処理も確認する
      const ids = Array.from({ length: 205 }, (_, i) => `bulk-${i}`);
      await env.DB.batch(
        ids.map((id) =>
          env.DB.prepare("INSERT INTO user (id, name, email) VALUES (?1, '', ?1 || '@example.com')").bind(id),
        ),
      );

      expect(await pseudonymizeStoredEmails()).toBe(205);
      const converted = await selectUsers();
      expect(new Set(converted.map(({ email }) => email)).size).toBe(205);
      expect(converted.every(({ email }) => PSEUDONYM_PATTERN.test(email))).toBe(true);

      expect(await pseudonymizeStoredEmails()).toBe(0);
      expect(await selectUsers()).toEqual(converted);
    });

    it("途中で失敗したまとまりは元のまま残り、原因を直して再実行すると残りも変換される", async () => {
      await createRawEmailUser("conflict");
      // 正規化すると同じになるアドレス（Better Authは小文字で保存するため、通常は存在しない）
      await queryRows("INSERT INTO user (id, name, email) VALUES ('conflict-2', '', 'CONFLICT@example.com')");
      const before = await selectUsers();

      const error = await pseudonymizeStoredEmails().catch((reason) => reason);
      expect(error).toBeInstanceOf(Error);
      expect(inspect(error).toLowerCase()).not.toContain("conflict@example.com");
      expect(await selectUsers()).toEqual(before);

      await queryRows("DELETE FROM user WHERE id = 'conflict-2'");
      expect(await pseudonymizeStoredEmails()).toBe(1);
      expect(await dumpStorage()).not.toContain("conflict@example.com");
    });
  });

  describe("新規登録", () => {
    const profile = { sub: "g-new", email: "New.User@Example.com" };

    it("登録・ログイン・ログアウトを通して、生のメールアドレスをDB・KV・Cookie・ログのどこにも残さない", async () => {
      signup.isPaused = false;

      const registered = await loginWithGoogle(getAuth(), profile);
      expect(registered.location).toBe("/auth/signup");

      const [user] = await selectUsers();
      expect(user.email).toBe(await pseudonymOf(profile.email));

      const loggedIn = await loginWithGoogle(getAuth(), profile);
      expect(loggedIn.location).toBe("/api/auth/redirect");
      const session = await getSession(loggedIn.cookie);
      expect(session?.user.id).toBe(user.id);

      const storage = await dumpStorage();
      expect(storage).toContain(user.email);

      const signOut = await getAuth().handler(createAuthRequest("/sign-out", { cookie: loggedIn.cookie, body: {} }));
      expect(signOut.status).toBe(200);
      expect(await getSession(loggedIn.cookie)).toBeNull();

      const outputs = [registered, loggedIn, session, storage, await dumpStorage(), logs];
      const cookies = [registered, loggedIn].flatMap(({ setCookies }) => setCookies.map(decodeCookie));
      for (const output of [...outputs, cookies]) {
        expect(JSON.stringify(output).toLowerCase()).not.toContain("new.user");
      }
    });

    it("同じメールアドレスの別のGoogleアカウントは、ユーザーを増やさず同じユーザーに紐づく", async () => {
      signup.isPaused = false;
      await loginWithGoogle(getAuth(), profile);

      const { location } = await loginWithGoogle(getAuth(), { sub: "g-other", email: " new.user@example.com" });

      expect(location).toBe("/api/auth/redirect");
      const [user, ...others] = await selectUsers();
      expect(others).toEqual([]);
      expect(await selectAccounts()).toEqual([
        { userId: user.id, accountId: "g-new" },
        { userId: user.id, accountId: "g-other" },
      ]);
    });

    it("別のメールアドレスなら、別の仮名を持つ別のユーザーになる", async () => {
      signup.isPaused = false;
      await loginWithGoogle(getAuth(), profile);
      await loginWithGoogle(getAuth(), { sub: "g-second", email: "second@example.com" });

      const emails = (await selectUsers()).map(({ email }) => email);
      expect(emails).toHaveLength(2);
      expect(new Set(emails)).toEqual(
        new Set([await pseudonymOf(profile.email), await pseudonymOf("second@example.com")]),
      );
    });

    it("IDトークンを直接送るログインでも、生のメールアドレスを保存しない", async () => {
      signup.isPaused = false;
      const token = await stubSignedIdToken(profile);

      const response = await getAuth().handler(
        createAuthRequest("/sign-in/social", { body: { provider: "google", idToken: { token } } }),
      );

      expect(response.status).toBe(200);
      expect(await selectUsers()).toMatchObject([{ email: await pseudonymOf(profile.email) }]);
      expect((await response.text()).toLowerCase()).not.toContain("new.user");
      expect(await dumpStorage()).not.toContain("new.user");
    });

    it("停止中は、メールアドレスを何も保存せずに拒否する", async () => {
      const { location } = await loginWithGoogle(getAuth(), profile);

      expect(location).toMatch(/^\/auth\/error\?error=signup_paused&/);
      expect(await selectUsers()).toEqual([]);
      expect(await dumpStorage()).not.toContain("new.user");
      expect(logs.join()).not.toContain("new.user");
    });

    it("仮名化を通らずに保存・更新しようとした生のメールアドレスは、フックが止める", async () => {
      signup.isPaused = false;
      const { internalAdapter } = await getAuth().$context;
      const raw = { name: "", email: "raw@example.com", emailVerified: true };

      await expect(internalAdapter.createUser(raw, { method: "admin" })).rejects.toThrow("仮名化されていない");
      expect(await selectUsers()).toEqual([]);

      await loginWithGoogle(getAuth(), profile);
      const [user] = await selectUsers();
      await expect(internalAdapter.updateUser(user.id, { email: "raw@example.com" })).rejects.toThrow(
        "仮名化されていない",
      );
      await internalAdapter.updateUser(user.id, { name: "更新できる" });
      expect(await selectUsers()).toMatchObject([{ email: user.email, name: "更新できる" }]);
    });
  });

  describe("β招待リスト", () => {
    const BETA_ALLOWED_EMAILS = "someone@example.com, Invited@Example.com";

    it("載っているメールアドレスは登録でき、載っていないものは拒否される", async () => {
      signup.isPaused = false;

      await withEnv({ BETA_ALLOWED_EMAILS }, async () => {
        const rejected = await loginWithGoogle(getAuth(), { sub: "g-uninvited", email: "uninvited@example.com" });
        expect(rejected.location).toMatch(/^\/auth\/error\?error=unable_to_create_user/);
        expect(await selectUsers()).toEqual([]);

        const accepted = await loginWithGoogle(getAuth(), { sub: "g-invited", email: "invited@example.com" });
        expect(accepted.location).toBe("/auth/signup");
        expect(await selectUsers()).toMatchObject([{ email: await pseudonymOf("invited@example.com") }]);
      });

      expect(logs.join()).toContain("招待が必要です");
      expect(logs.join()).not.toContain("invited@example.com");
    });

    it("載っていない登録済みユーザーも、これまで通りログインできる", async () => {
      const profile = await createRawEmailUser("member");
      await pseudonymizeStoredEmails();

      await withEnv({ BETA_ALLOWED_EMAILS }, async () => {
        const { location } = await loginWithGoogle(getAuth(), profile);
        expect(location).toBe("/api/auth/redirect");
      });
    });
  });

  describe("連携と退会", () => {
    it("ログイン中のユーザーに、同じメールアドレスのGoogleアカウントを追加で連携できる", async () => {
      const profile = await createRawEmailUser("linker");
      await pseudonymizeStoredEmails();
      const { cookie } = await loginWithGoogle(getAuth(), profile);

      const linked = await linkWithGoogle(getAuth(), { ...profile, sub: "g-linked" }, cookie);
      expect(linked.location).toBe("/settings");

      const rejected = await linkWithGoogle(getAuth(), { sub: "g-different", email: "different@example.com" }, cookie);
      expect(rejected.location).toMatch(/error=email_does(n't|_not)_match/i);

      expect(await selectAccounts()).toEqual([
        { userId: "linker", accountId: "g-linked" },
        { userId: "linker", accountId: "g-linker" },
      ]);
    });

    it("退会すると仮名も消え、同じGoogleアカウントで新しいユーザーとして登録し直せる", async () => {
      const profile = await createRawEmailUser("leaver");
      await pseudonymizeStoredEmails();
      const { cookie } = await loginWithGoogle(getAuth(), profile);

      const formData = new FormData();
      formData.append("confirmation", "またね");
      const { result } = await runInRequest(cookie, () => deleteAccountFn({ data: formData }));

      expect(result).toEqual({ success: true, isCleanupPending: false });
      expect(await dumpStorage()).not.toContain(await pseudonymOf(profile.email));

      signup.isPaused = false;
      expect((await loginWithGoogle(getAuth(), profile)).location).toBe("/auth/signup");
      const [user, ...others] = await selectUsers();
      expect(others).toEqual([]);
      expect(user.id).not.toBe("leaver");
      expect(user.email).toBe(await pseudonymOf(profile.email));
    });
  });

  describe("BETTER_AUTH_SECRETを変えたとき", () => {
    it("既存のセッションは切れるが、同じGoogleアカウントで同じユーザーに再ログインできる（仮名は古い鍵のまま）", async () => {
      const profile = await createRawEmailUser("rotated");
      await pseudonymizeStoredEmails();
      const oldPseudonym = await pseudonymOf(profile.email);
      const { cookie } = await loginWithGoogle(getAuth(), profile);

      await withEnv({ BETTER_AUTH_SECRET: OTHER_SECRET }, async () => {
        expect(await getSession(cookie)).toBeNull();

        for (let i = 0; i < 2; i++) {
          const login = await loginWithGoogle(getAuth(), profile);
          expect(login.location).toBe("/api/auth/redirect");
          expect(await getSession(login.cookie)).toMatchObject({ user: { id: "rotated" } });
        }

        expect(await selectUsers()).toMatchObject([{ id: "rotated", email: oldPseudonym }]);
      });
    });

    it("同じメールアドレスの別のGoogleアカウントは、同じユーザーと判定できず別のユーザーになる", async () => {
      signup.isPaused = false;
      const profile = await createRawEmailUser("split");
      await pseudonymizeStoredEmails();

      await withEnv({ BETTER_AUTH_SECRET: OTHER_SECRET }, async () => {
        const { location } = await loginWithGoogle(getAuth(), { ...profile, sub: "g-split-2" });
        expect(location).toBe("/auth/signup");
      });

      expect(await selectUsers()).toHaveLength(2);
    });

    it("新規登録とβ招待リストの照合は、新しい鍵でそのまま動く", async () => {
      signup.isPaused = false;

      await withEnv({ BETTER_AUTH_SECRET: OTHER_SECRET, BETA_ALLOWED_EMAILS: "invited@example.com" }, async () => {
        const { location } = await loginWithGoogle(getAuth(), { sub: "g-invited", email: "invited@example.com" });
        expect(location).toBe("/auth/signup");
      });

      expect(await selectUsers()).toMatchObject([{ email: await pseudonymOf("invited@example.com", OTHER_SECRET) }]);
    });
  });

  it("ログイン中のどのDB操作が失敗しても、生のメールアドレスをログと移動先に出さない", async () => {
    signup.isPaused = false;
    const profile = { sub: "g-broken", email: "broken@example.com" };

    for (const table of ["user", "account", "session"]) {
      await queryRows("DELETE FROM user");
      logs.length = 0;
      await queryRows(`ALTER TABLE ${table} RENAME TO ${table}_broken`);

      try {
        const { location, setCookies } = await loginWithGoogle(getAuth(), profile).catch((error) => {
          logs.push(inspect(error, { depth: 10 }).toLowerCase());
          return { location: "", setCookies: [] };
        });

        expect(logs.join(), table).toContain("no such table");
        expect([...logs, location, ...setCookies.map(decodeCookie)].join().toLowerCase(), table).not.toContain(
          "broken@",
        );
      } finally {
        await queryRows(`ALTER TABLE ${table}_broken RENAME TO ${table}`);
      }
    }
  });
});

/** Cookieの値を、URLエンコードとBase64を戻した形も含めて返す */
function decodeCookie(cookie: string): string {
  const value = decodeURIComponent(cookie);
  const parts = value.split(/[=;.\s]/).map((part) => Buffer.from(part, "base64url").toString("utf8"));
  return [value, ...parts].join("\n");
}

/** Googleの公開鍵を差し替え、その鍵で署名したIDトークンを作る */
async function stubSignedIdToken(profile: { sub: string; email: string }): Promise<string> {
  const { publicKey, privateKey } = await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  );
  const jwk = { ...(await crypto.subtle.exportKey("jwk", publicKey)), kid: "test", alg: "RS256", use: "sig" };
  const originalFetch = globalThis.fetch;

  vi.stubGlobal("fetch", async (...args: Parameters<typeof fetch>) => {
    const url = args[0] instanceof Request ? args[0].url : String(args[0]);
    return url.startsWith("https://www.googleapis.com/oauth2/v3/certs")
      ? Response.json({ keys: [jwk] })
      : originalFetch(...args);
  });

  const now = Math.floor(Date.now() / 1000);
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const payload = [
    encode({ alg: "RS256", kid: "test" }),
    encode({
      ...profile,
      email_verified: true,
      iss: "https://accounts.google.com",
      aud: env.GOOGLE_CLIENT_ID,
      iat: now,
      exp: now + 600,
    }),
  ].join(".");
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, Buffer.from(payload));

  return `${payload}.${Buffer.from(signature).toString("base64url")}`;
}
