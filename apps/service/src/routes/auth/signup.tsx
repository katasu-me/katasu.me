import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { Loading } from "@/components/Loading";
import SignUpForm from "@/features/auth/components/SignUpForm";
import { requireAuth } from "@/features/auth/libs/auth";
import { generateMetadata } from "@/libs/meta";

const signupPageBeforeLoadFn = createServerFn().handler(async () => {
  const { session } = await requireAuth();

  // 新規登録済ならマイページへリダイレクト
  if (session.user.name) {
    throw redirect({
      to: "/user/$userSlug",
      params: { userSlug: session.user.id },
      search: {
        view: "timeline",
        page: 1,
      },
    });
  }
});

export const Route = createFileRoute("/auth/signup")({
  component: RouteComponent,
  pendingComponent: () => <Loading className="col-start-2 h-screen" />,
  beforeLoad: async () => {
    return signupPageBeforeLoadFn();
  },
  head: () => {
    return {
      meta: generateMetadata({
        pageTitle: "新規登録",
        noindex: true,
      }),
    };
  },
});

function RouteComponent() {
  return (
    <div className="col-span-full grid min-h-[95vh] grid-cols-subgrid content-center gap-y-12 py-16">
      <SignUpForm className="col-start-2 flex flex-col items-center justify-center" />
      {/* 同意前のユーザーには自分のページがないため、同意しない人が退会できるようここから設定へ案内する */}
      <p className="col-start-2 text-center text-sm text-warm-black-50">
        <Link className="transition-all duration-400 ease-magnetic hover:underline" to="/settings">
          ログアウト・アカウントの削除はこちら
        </Link>
      </p>
    </div>
  );
}
