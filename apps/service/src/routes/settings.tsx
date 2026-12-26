import { createFileRoute } from "@tanstack/react-router";
import { createServerFn, useServerFn } from "@tanstack/react-start";
import type { PropsWithChildren } from "react";
import { css } from "styled-system/css";
import Button from "@/components/Button";
import Footer from "@/components/Footer";
import Header from "@/components/Header";
import { Loading } from "@/components/Loading";
import Message from "@/components/Message";
import SignOutButton from "@/features/auth/components/SignOutButton";
import { requireAuth } from "@/features/auth/libs/auth";
import { cachedFetchPublicUserDataById } from "@/features/auth/libs/cached-user-data";
import SeeyouSoonDrawer from "@/features/settings/components/SeeyouSoonDrawer";
import { deleteAccountFn } from "@/features/settings/server-fn/delete-account";
import { generateMetadata } from "@/libs/meta";

const settingsPageLoaderFn = createServerFn().handler(async () => {
  const { session } = await requireAuth();
  const userResult = await cachedFetchPublicUserDataById(session.user.id);

  if (!userResult.success || !userResult.data) {
    throw new Error("ユーザー情報の取得に失敗しました");
  }

  return { user: userResult.data };
});

export const Route = createFileRoute("/settings")({
  component: RouteComponent,
  pendingComponent: () => <Loading cssProps={css.raw({ gridColumnStart: "2", h: "screen" })} />,
  errorComponent: () => <Message message="設定の読み込みに失敗しました" icon="error" />,
  loader: async () => {
    return settingsPageLoaderFn();
  },
  head: () => {
    return {
      meta: generateMetadata({
        pageTitle: "設定",
        noindex: true,
      }),
    };
  },
});

const DELETED_WITH_PENDING_CLEANUP_MESSAGE =
  "アカウントを削除しました。一部のデータをまだ削除できていないため、のちほど自動で削除します。またね！";

/** ログイン中に取得したデータをブラウザに残さないよう、ページごと読み込み直してトップへ移動する */
const leaveToTop = () => window.location.replace("/");

function RouteComponent() {
  const { user } = Route.useLoaderData();
  const deleteAccount = useServerFn(deleteAccountFn);
  // 同意前のユーザーは名前が空で、公開ページもまだない
  const isRegistered = Boolean(user.termsAgreedAt && user.privacyPolicyAgreedAt);

  return (
    <div
      className={css({
        gridColumn: "1 / -1",
        display: "grid",
        gridTemplateColumns: "subgrid",
        rowGap: "12",
        py: "16",
      })}
    >
      {isRegistered && <Header user={user} />}

      <h1 className={css({ gridColumnStart: "2", fontSize: "4xl", lineHeight: "10" })}>設定</h1>

      {isRegistered && (
        <Section title="ユーザー情報">
          <dl
            className={css({
              display: "grid",
              gridTemplateColumns: "auto 1fr",
              columnGap: "6",
              rowGap: "2",
              fontSize: "sm",
              lineHeight: "6",
              "& dt": { fontWeight: "bold" },
              "& dd": { overflowWrap: "anywhere" },
            })}
          >
            <dt>ユーザー名</dt>
            <dd>{user.name}</dd>
            <dt>カスタムURL</dt>
            <dd>{user.customUrl ?? "未設定"}</dd>
          </dl>
        </Section>
      )}

      <Section title="ログアウト">
        <SignOutButton cssProps={css.raw({ alignSelf: "flex-start" })} onSuccess={leaveToTop} />
      </Section>

      <Section title="アカウントの削除">
        <p className={css({ fontSize: "sm", lineHeight: "6" })}>
          アカウントと、投稿した画像やタグがすべて削除されます。この操作は取り消せません。
        </p>
        <SeeyouSoonDrawer
          deleteAccount={deleteAccount}
          onSuccess={({ isCleanupPending }) => {
            window.alert(
              isCleanupPending ? DELETED_WITH_PENDING_CLEANUP_MESSAGE : "アカウントを削除しました。またね！",
            );
            leaveToTop();
          }}
        >
          <Button variant="danger" cssProps={css.raw({ alignSelf: "flex-start" })}>
            アカウントを削除する
          </Button>
        </SeeyouSoonDrawer>
      </Section>

      <Footer cssProps={css.raw({ gridColumnStart: "2" })} />
    </div>
  );
}

function Section({ title, children }: PropsWithChildren<{ title: string }>) {
  return (
    <section className={css({ gridColumnStart: "2", display: "flex", flexDirection: "column", gap: "4" })}>
      <h2 className={css({ fontSize: "xl", lineHeight: "7" })}>{title}</h2>
      {children}
    </section>
  );
}
