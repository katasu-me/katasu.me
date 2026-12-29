// @vitest-environment node
import { env } from "cloudflare:workers";
import fs from "node:fs";
import path from "node:path";
import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deleteAccountFn } from "@/features/settings/server-fn/delete-account";
import { createAuthRequest, linkWithGoogle, loginWithGoogle } from "../../../../test/google-login";
import { createUser, queryRows, setupPlatform, withEnv } from "../../../../test/platform";
import { runInRequest } from "../../../../test/server-fn";
import { getAuth } from "./auth";
import { assertPseudonymousEmail, toPseudonymousEmail } from "./email-pseudonym";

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

/** 本番で実行するものと同じSQL */
const PSEUDONYMIZE_SQL = fs.readFileSync(
  path.resolve(
    import.meta.dirname,
    "../../../../../../packages/service-db/src/maintenance/pseudonymize-user-emails.sql",
  ),
  "utf8",
);

type UserRow = { id: string; email: string; [column: string]: unknown };

const selectUsers = () => queryRows<UserRow>("SELECT * FROM user ORDER BY id");

const selectAccounts = () =>
  queryRows<{ userId: string; accountId: string }>("SELECT userId, accountId FROM account ORDER BY accountId");

/** 保存済みのメールアドレスを一括で仮名に置き換え、変更した件数を返す */
async function pseudonymizeStoredEmails(): Promise<number> {
  const { meta } = await env.DB.prepare(PSEUDONYMIZE_SQL).run();
  return meta.changes;
}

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

  it("仮名ではない値の保存を、値を含まないエラーで止める", () => {
    const message = /^仮名化されていないメールアドレスは保存できません$/;

    expect(toPseudonymousEmail("123")).toBe("google-123@users.katasu.invalid");
    expect(() => assertPseudonymousEmail(toPseudonymousEmail("123"))).not.toThrow();
    for (const email of ["user@example.com", "google-1@example.com", "a@b.c google-1@users.katasu.invalid"]) {
      expect(() => assertPseudonymousEmail(email)).toThrow(message);
    }
  });

  describe("登録済みユーザー", () => {
    it("一括変換した後も、同じGoogleアカウントで何度でも同じユーザーにログインでき、仮名のまま変わらない", async () => {
      const profile = await createRawEmailUser("existing");
      const [before] = await selectUsers();
      expect(before.email).toBe(profile.email);

      expect(await pseudonymizeStoredEmails()).toBe(1);

      const expected = [{ ...before, email: "google-g-existing@users.katasu.invalid" }];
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
      const { cookie } = await loginWithGoogle(getAuth(), await createRawEmailUser("signed-in"));

      await pseudonymizeStoredEmails();

      expect(await getSession(cookie)).toMatchObject({
        user: { id: "signed-in", email: toPseudonymousEmail("g-signed-in") },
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
      expect(await selectUsers()).toMatchObject([{ id: "renamed", email: toPseudonymousEmail(profile.sub) }]);
      expect(await dumpStorage()).not.toContain("renamed-new@example.com");
    });

    it("BETTER_AUTH_SECRETを変えると既存のセッションは切れるが、同じユーザーに再ログインでき、仮名も変わらない", async () => {
      const profile = await createRawEmailUser("rotated");
      await pseudonymizeStoredEmails();
      const { cookie } = await loginWithGoogle(getAuth(), profile);

      await withEnv({ BETTER_AUTH_SECRET: "other-secret-other-secret-other-secret" }, async () => {
        expect(await getSession(cookie)).toBeNull();

        const login = await loginWithGoogle(getAuth(), profile);
        expect(login.location).toBe("/api/auth/redirect");
        expect(await getSession(login.cookie)).toMatchObject({ user: { id: "rotated" } });
        expect(await selectUsers()).toMatchObject([{ id: "rotated", email: toPseudonymousEmail(profile.sub) }]);
      });
    });
  });

  describe("一括変換", () => {
    it("変換済みの行には触れず、何度実行しても同じ結果になる", async () => {
      for (const id of ["bulk-1", "bulk-2", "bulk-3"]) {
        await createRawEmailUser(id);
      }

      expect(await pseudonymizeStoredEmails()).toBe(3);
      const converted = await selectUsers();
      expect(converted.map(({ email }) => email)).toEqual(
        ["g-bulk-1", "g-bulk-2", "g-bulk-3"].map((sub) => toPseudonymousEmail(sub)),
      );

      expect(await pseudonymizeStoredEmails()).toBe(0);
      expect(await selectUsers()).toEqual(converted);
    });

    it("Googleアカウントが複数あるユーザーは、最初に連携したものから仮名を作り、どちらでもログインできる", async () => {
      const profile = await createRawEmailUser("multiple");
      await queryRows(
        "INSERT INTO account (id, userId, accountId, providerId, createdAt) VALUES ('a-first', 'multiple', 'g-first', 'google', 1)",
      );

      await pseudonymizeStoredEmails();

      for (const sub of [profile.sub, "g-first"]) {
        const { location } = await loginWithGoogle(getAuth(), { ...profile, sub });
        expect(location).toBe("/api/auth/redirect");
      }
      expect(await selectUsers()).toMatchObject([{ id: "multiple", email: toPseudonymousEmail("g-first") }]);
    });

    it("Googleアカウントのないユーザーがいると、誰も変換せずに失敗する", async () => {
      await createRawEmailUser("convertible");
      await createUser("no-account");
      const before = await selectUsers();

      await expect(pseudonymizeStoredEmails()).rejects.toThrow("NOT NULL constraint failed: user.email");

      expect(await selectUsers()).toEqual(before);
    });
  });

  describe("新規登録", () => {
    const profile = { sub: "g-new", email: "New.User@Example.com" };

    it("登録・ログイン・ログアウトを通して、生のメールアドレスをDB・KV・Cookie・ログのどこにも残さない", async () => {
      signup.isPaused = false;

      const registered = await loginWithGoogle(getAuth(), profile);
      expect(registered.location).toBe("/auth/signup");

      const [user] = await selectUsers();
      expect(user.email).toBe("google-g-new@users.katasu.invalid");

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

    it("同じメールアドレスでも、別のGoogleアカウントなら別のユーザーになる", async () => {
      signup.isPaused = false;
      await loginWithGoogle(getAuth(), profile);

      const { location } = await loginWithGoogle(getAuth(), { ...profile, sub: "g-other" });

      expect(location).toBe("/auth/signup");
      const users = await selectUsers();
      expect(new Set(users.map(({ email }) => email))).toEqual(
        new Set([toPseudonymousEmail("g-new"), toPseudonymousEmail("g-other")]),
      );
      const accounts = await selectAccounts();
      expect(accounts.map(({ accountId }) => accountId)).toEqual(["g-new", "g-other"]);
      expect(new Set(accounts.map(({ userId }) => userId)).size).toBe(2);
    });

    it("IDトークンを直接送るログインでも、生のメールアドレスを保存しない", async () => {
      signup.isPaused = false;
      const token = await stubSignedIdToken(profile);

      const response = await getAuth().handler(
        createAuthRequest("/sign-in/social", { body: { provider: "google", idToken: { token } } }),
      );

      expect(response.status).toBe(200);
      expect(await selectUsers()).toMatchObject([{ email: toPseudonymousEmail(profile.sub) }]);
      expect((await response.text()).toLowerCase()).not.toContain("new.user");
      expect(await dumpStorage()).not.toContain("new.user");
    });

    it("Googleからメールアドレスを受け取らなくても、登録もログインもできる", async () => {
      signup.isPaused = false;

      expect((await loginWithGoogle(getAuth(), { sub: "g-no-email" })).location).toBe("/auth/signup");
      expect((await loginWithGoogle(getAuth(), { sub: "g-no-email" })).location).toBe("/api/auth/redirect");
      expect(await selectUsers()).toMatchObject([{ email: toPseudonymousEmail("g-no-email") }]);
    });

    it("停止中は、招待の有無によらず停止中のエラーで拒否し、何も保存しない", async () => {
      for (const BETA_ALLOWED_EMAILS of ["", "someone@example.com", profile.email]) {
        await withEnv({ BETA_ALLOWED_EMAILS }, async () => {
          const { location, cookie } = await loginWithGoogle(getAuth(), profile);

          expect(location).toMatch(/^\/auth\/error\?error=signup_paused&/);
          expect(cookie).not.toContain("session_token");
        });
      }

      expect(await selectUsers()).toEqual([]);
      expect(await selectAccounts()).toEqual([]);
      expect(await dumpStorage()).not.toContain("new.user");
      expect(logs.join()).not.toContain("new.user");
    });

    it("仮名化を通らずに保存・更新しようとした生のメールアドレスは、フックが止める", async () => {
      signup.isPaused = false;
      const { internalAdapter } = await getAuth().$context;

      await loginWithGoogle(getAuth(), profile);
      const [user] = await selectUsers();
      const raw = { name: "", email: "raw@example.com", emailVerified: true };
      const rawAccount = { providerId: "google", accountId: "g-raw" };

      await expect(internalAdapter.createOAuthUser(raw, rawAccount)).rejects.toThrow("仮名化されていない");
      await expect(internalAdapter.updateUser(user.id, { email: raw.email })).rejects.toThrow("仮名化されていない");
      await internalAdapter.updateUser(user.id, { name: "更新できる" });
      expect(await selectUsers()).toMatchObject([{ email: user.email, name: "更新できる" }]);
    });
  });

  describe("β招待リスト", () => {
    const BETA_ALLOWED_EMAILS = "someone@example.com, Invited@Example.com";

    it("載っているメールアドレスは登録でき、載っていないものは何も保存せずに拒否される", async () => {
      signup.isPaused = false;

      await withEnv({ BETA_ALLOWED_EMAILS }, async () => {
        for (const profile of [{ sub: "g-uninvited", email: "uninvited@example.com" }, { sub: "g-no-email" }]) {
          const { location, cookie } = await loginWithGoogle(getAuth(), profile);

          expect(location).toMatch(/^\/auth\/error\?error=invitation_required&/);
          expect(location).not.toContain("uninvited");
          expect(cookie).not.toContain("session_token");
        }
        expect(await selectUsers()).toEqual([]);
        expect(await selectAccounts()).toEqual([]);

        const accepted = await loginWithGoogle(getAuth(), { sub: "g-invited", email: "invited@example.COM" });
        expect(accepted.location).toBe("/auth/signup");
        expect(await selectUsers()).toMatchObject([{ email: toPseudonymousEmail("g-invited") }]);
      });

      expect(await dumpStorage()).not.toContain("invited@example.com");
      expect(logs.join()).not.toContain("invited@example.com");
    });

    it("載っていない登録済みユーザーも、これまで通りログインできる", async () => {
      const profile = await createRawEmailUser("member");
      await pseudonymizeStoredEmails();
      signup.isPaused = false;

      await withEnv({ BETA_ALLOWED_EMAILS }, async () => {
        const { location } = await loginWithGoogle(getAuth(), profile);
        expect(location).toBe("/api/auth/redirect");
      });
    });
  });

  describe("連携と退会", () => {
    it("同じGoogleアカウントは連携し直せるが、別のGoogleアカウントはメールアドレスが同じでも追加できない", async () => {
      const profile = await createRawEmailUser("linker");
      await pseudonymizeStoredEmails();
      const { cookie } = await loginWithGoogle(getAuth(), profile);

      const relinked = await linkWithGoogle(getAuth(), profile, cookie);
      expect(relinked.location).toBe("/settings");

      const rejected = await linkWithGoogle(getAuth(), { ...profile, sub: "g-different" }, cookie);
      expect(rejected.location).toMatch(/^\/auth\/error\?error=/);
      expect(rejected.location).not.toContain(profile.email);

      expect(await selectAccounts()).toEqual([{ userId: "linker", accountId: profile.sub }]);
      expect(await dumpStorage()).not.toContain(profile.email);
    });

    it("退会すると仮名も消え、同じGoogleアカウントで新しいユーザーとして登録し直せる", async () => {
      const profile = await createRawEmailUser("leaver");
      await pseudonymizeStoredEmails();
      const { cookie } = await loginWithGoogle(getAuth(), profile);

      const formData = new FormData();
      formData.append("confirmation", "またね");
      const { result } = await runInRequest(cookie, () => deleteAccountFn({ data: formData }));

      expect(result).toEqual({ success: true, isCleanupPending: false });
      expect(await dumpStorage()).not.toContain(profile.sub);

      signup.isPaused = false;
      expect((await loginWithGoogle(getAuth(), profile)).location).toBe("/auth/signup");
      const users = await selectUsers();
      expect(users).toMatchObject([{ email: toPseudonymousEmail(profile.sub) }]);
      expect(users[0].id).not.toBe("leaver");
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
