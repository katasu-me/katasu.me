import { createFileRoute } from "@tanstack/react-router";
import { css } from "styled-system/css";
import { fallback, object, optional, parse, string } from "valibot";
import { Loading } from "@/components/Loading";
import MessagePage from "@/components/MessagePage";
import { SIGNUP_PAUSED_ERROR_CODE, SIGNUP_PAUSED_MESSAGE } from "@/features/auth/constants/signup";
import { generateMetadata } from "@/libs/meta";

const searchParamsSchema = object({
  error: fallback(optional(string()), undefined),
});

export const Route = createFileRoute("/auth/error")({
  component: RouteComponent,
  validateSearch: (search) => parse(searchParamsSchema, search),
  pendingComponent: () => <Loading cssProps={css.raw({ gridColumnStart: "2", h: "screen" })} />,
  head: () => {
    return {
      meta: generateMetadata({
        pageTitle: "認証エラー",
        noindex: true,
      }),
    };
  },
});

function RouteComponent() {
  // URLの文言は誰でも書き換えられるため、error_descriptionは表示せずコードだけで判定する
  const { error } = Route.useSearch();

  if (error === SIGNUP_PAUSED_ERROR_CODE) {
    return (
      <MessagePage title={SIGNUP_PAUSED_MESSAGE} showBackButton>
        <p>再開までしばらくお待ちください 🙇</p>
        <p className={css({ mt: "2", fontSize: "sm" })}>登録済みの方は、登録したアカウントでログインできます。</p>
      </MessagePage>
    );
  }

  return (
    <MessagePage title="Error" showBackButton>
      <p>認証に失敗しました</p>
      <p>しばらく時間をおいて、再度お試しください 🙇</p>
    </MessagePage>
  );
}
