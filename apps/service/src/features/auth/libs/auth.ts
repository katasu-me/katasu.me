import { env } from "cloudflare:workers";
import * as schema from "@katasu.me/service-db";
import { redirect } from "@tanstack/react-router";
import { getRequestHeaders, setCookie } from "@tanstack/react-start/server";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import { tanstackStartCookies } from "better-auth/tanstack-start";
import { drizzle } from "drizzle-orm/d1";
import { nanoid } from "nanoid";
import { logAuthMessage, logError } from "@/libs/log-error";
import { IS_SIGNUP_PAUSED, SIGNUP_PAUSED_ERROR_CODE, SIGNUP_PAUSED_MESSAGE } from "../constants/signup";
import { isInvitedToBeta } from "./beta-invitation";
import { assertPseudonymousEmail, toPseudonymousEmail } from "./email-pseudonym";
import { withSafeErrors } from "./safe-adapter";

/** Googleのトークンはログイン時の本人確認にしか使わないため保存しない（IDトークンには氏名とメールアドレスも含まれる） */
const EMPTY_OAUTH_TOKENS = {
  accessToken: null,
  refreshToken: null,
  idToken: null,
  accessTokenExpiresAt: null,
  refreshTokenExpiresAt: null,
};

/**
 * 接続元の情報は使っていないため保存しない
 *
 * NOTE: `advanced.ipAddress.disableIpTracking` はログイン試行の回数制限まで無効にするため使わない
 */
const EMPTY_CLIENT_INFO = {
  ipAddress: null,
  userAgent: null,
};

export function getAuth() {
  return betterAuth({
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    database: withSafeErrors(
      drizzleAdapter(drizzle(env.DB, { schema }), {
        provider: "sqlite",
      }),
    ),
    logger: {
      log: logAuthMessage,
    },
    session: {
      expiresIn: 60 * 60 * 24 * 7, // 7日間
      updateAge: 60 * 60 * 24, // 24時間ごとに更新
      // cookieCacheは使わない。署名のみのCookieにメールアドレスなどが入り、退会・ログアウト後も期限まで有効になるため
    },
    socialProviders: {
      google: {
        clientId: env.GOOGLE_CLIENT_ID ?? "",
        clientSecret: env.GOOGLE_CLIENT_SECRET ?? "",
        // メールアドレスは保存しない。Better Authが検索や保存に使う前に、GoogleのアカウントIDから作った仮名へ置き換える。
        // TODO: クローズドβの終了後は招待リストの照合も不要になるため、emailスコープを外してメールアドレスを受け取らないようにできる
        //       （disableDefaultScope: true, scope: ["openid"], includeGrantedScopes: false）
        mapProfileToUser: ({ sub }) => ({ email: toPseudonymousEmail(sub) }),
      },
    },
    user: {
      // クローズドβテストユーザーのみに制限
      // user.emailは仮名になっているため、Googleから受け取ったままのプロフィールで照合する
      // TODO: リリース時に削除
      validateUserInfo: ({ source }) => {
        // 新規登録の停止中は、招待の有無によらず下のフックが停止中のエラーを返す
        if (source.action !== "create-user" || IS_SIGNUP_PAUSED) {
          return;
        }

        if (!isInvitedToBeta(source.oauth?.profile?.email, env.BETA_ALLOWED_EMAILS)) {
          return { error: "invitation_required", errorDescription: "クローズドβテストへの参加には招待が必要です" };
        }
      },
    },
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            if (IS_SIGNUP_PAUSED) {
              throw new APIError("FORBIDDEN", {
                code: SIGNUP_PAUSED_ERROR_CODE,
                message: SIGNUP_PAUSED_MESSAGE,
              });
            }

            assertPseudonymousEmail(user.email);

            // ユーザー名とアイコン画像はユーザーが設定するので空にする
            return {
              data: {
                ...user,
                name: "",
                image: null,
              },
            };
          },
        },
        update: {
          before: async ({ email }) => {
            if (email !== undefined) {
              assertPseudonymousEmail(email);
            }
          },
        },
      },
      account: {
        create: { before: async () => ({ data: EMPTY_OAUTH_TOKENS }) },
        update: { before: async () => ({ data: EMPTY_OAUTH_TOKENS }) },
      },
      session: {
        create: { before: async () => ({ data: EMPTY_CLIENT_INFO }) },
        update: { before: async () => ({ data: EMPTY_CLIENT_INFO }) },
      },
    },
    advanced: {
      database: {
        generateId: ({ size }) => {
          return nanoid(size);
        },
      },
    },
    plugins: [tanstackStartCookies()],
  });
}

/**
 * ユーザーのセッションを取得
 * @param db D1Database
 * @return セッション
 */
export async function getUserSession() {
  const auth = getAuth();
  const headers = getRequestHeaders();

  const session = await auth.api.getSession({
    headers,
  });

  return { auth, session };
}

/**
 * 認証を要求してセッション情報を取得する
 * 認証されていない場合はトップへリダイレクトする
 * @param db D1Database
 * @return BetterAuthインスタンス, セッション情報
 */
export async function requireAuth(): Promise<{
  auth: ReturnType<typeof getAuth>;
  session: NonNullable<Awaited<ReturnType<ReturnType<typeof getAuth>["api"]["getSession"]>>>;
}> {
  const { auth, session } = await getUserSession();

  // アカウントが存在しない場合はトップへリダイレクト
  if (!session || !session.user?.id) {
    throw redirect({
      to: "/",
    });
  }

  return { auth, session };
}

/**
 * 現在のセッションを破棄し、ブラウザのセッションCookieを消す
 *
 * サーバー側で破棄できなくても、Cookieは必ず期限切れにする
 */
export async function destroySession(auth: ReturnType<typeof getAuth>): Promise<void> {
  try {
    await auth.api.signOut({ headers: getRequestHeaders() });
  } catch (error) {
    logError("[auth] セッションの破棄に失敗しました:", error);

    const { name, attributes } = (await auth.$context).authCookies.sessionToken;
    const { path, domain, secure, httpOnly } = attributes;
    setCookie(name, "", { path, domain, secure, httpOnly, maxAge: 0 });
  }
}
