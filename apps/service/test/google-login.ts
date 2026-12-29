import { vi } from "vitest";
import type { getAuth } from "@/features/auth/libs/auth";
import { createUser, queryRows } from "./platform";

type Auth = ReturnType<typeof getAuth>;

type GoogleProfile = {
  sub: string;
  /** emailスコープを要求しない場合は含まれない */
  email?: string;
};

export const GOOGLE_ACCESS_TOKEN = "google-access-token";
export const GOOGLE_REFRESH_TOKEN = "google-refresh-token";

/** ログイン元として送るヘッダー */
export const CLIENT_IP = "203.0.113.10";
export const CLIENT_USER_AGENT = "TestBrowser/1.0";

const encodeJwtPart = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

function createIdToken(profile: GoogleProfile): string {
  const payload = { ...profile, email_verified: true, name: "Google Name", picture: "https://example.com/p.png" };
  return [encodeJwtPart({ alg: "none" }), encodeJwtPart(payload), "signature"].join(".");
}

/** Googleのトークン発行だけを差し替える（ほかの通信はそのまま通す） */
export function stubGoogleToken(profile: GoogleProfile) {
  const originalFetch = globalThis.fetch;

  vi.stubGlobal("fetch", async (...args: Parameters<typeof fetch>) => {
    const url = args[0] instanceof Request ? args[0].url : String(args[0]);

    if (!url.startsWith("https://oauth2.googleapis.com/token")) {
      return originalFetch(...args);
    }

    return Response.json({
      access_token: GOOGLE_ACCESS_TOKEN,
      refresh_token: GOOGLE_REFRESH_TOKEN,
      id_token: createIdToken(profile),
      expires_in: 3600,
      refresh_token_expires_in: 7200,
      scope: "openid email profile",
      token_type: "Bearer",
    });
  });
}

/** Set-Cookieの一覧を、次のリクエストで送るCookieヘッダーに変換する（期限切れにされたものは除く） */
export function toCookieHeader(setCookies: string[]): string {
  return setCookies
    .filter((cookie) => !/max-age=0/i.test(cookie))
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
}

export function createAuthRequest(path: string, init: { cookie?: string; body?: object } = {}): Request {
  return new Request(`http://localhost:3000/api/auth${path}`, {
    method: init.body ? "POST" : "GET",
    headers: {
      origin: "http://localhost:3000",
      "x-forwarded-for": CLIENT_IP,
      "user-agent": CLIENT_USER_AGENT,
      ...(init.body && { "content-type": "application/json" }),
      ...(init.cookie && { cookie: init.cookie }),
    },
    body: init.body && JSON.stringify(init.body),
  });
}

/** Googleの画面から戻ってきた後のコールバックを実行する */
async function finishGoogleFlow(auth: Auth, startResponse: Response, cookie = "") {
  const { url } = (await startResponse.json()) as { url: string };
  const state = new URL(url).searchParams.get("state");

  const callbackResponse = await auth.handler(
    createAuthRequest(`/callback/google?code=code&state=${state}`, {
      cookie: [cookie, toCookieHeader(startResponse.headers.getSetCookie())].filter(Boolean).join("; "),
    }),
  );

  const setCookies = callbackResponse.headers.getSetCookie();

  return {
    location: callbackResponse.headers.get("location") ?? "",
    setCookies,
    cookie: toCookieHeader(setCookies),
  };
}

/** Googleログインを開始からコールバックまで通しで実行する */
export async function loginWithGoogle(auth: Auth, profile: GoogleProfile) {
  stubGoogleToken(profile);

  const startResponse = await auth.handler(
    createAuthRequest("/sign-in/social", {
      body: {
        provider: "google",
        callbackURL: "/api/auth/redirect",
        newUserCallbackURL: "/auth/signup",
        errorCallbackURL: "/auth/error",
      },
    }),
  );

  return finishGoogleFlow(auth, startResponse);
}

/** ログイン中のユーザーに、Googleアカウントを追加で連携する */
export async function linkWithGoogle(auth: Auth, profile: GoogleProfile, cookie: string) {
  stubGoogleToken(profile);

  const startResponse = await auth.handler(
    createAuthRequest("/link-social", {
      cookie,
      body: { provider: "google", callbackURL: "/settings", errorCallbackURL: "/auth/error" },
    }),
  );

  return finishGoogleFlow(auth, startResponse, cookie);
}

/** 登録済みユーザーを作ってログインし、セッションのCookieを返す */
export async function createLoggedInUser(auth: ReturnType<typeof getAuth>, id: string): Promise<string> {
  await createUser(id);
  await queryRows("INSERT INTO account (id, userId, accountId, providerId) VALUES (?1, ?1, ?1, 'google')", id);
  const { cookie } = await loginWithGoogle(auth, { sub: id, email: `${id}@example.com` });
  return cookie;
}
