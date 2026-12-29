import { createFileRoute } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { useState } from "react";
import IconCheck from "@/assets/icons/check.svg?react";
import IconLayoutFilled from "@/assets/icons/layout-filled.svg?react";
import IconMoodMrrr from "@/assets/icons/mood-wrrr.svg?react";
import IconSeedling from "@/assets/icons/seedling.svg?react";
import IconUser from "@/assets/icons/user.svg?react";
import Button from "@/components/Button";
import Footer from "@/components/Footer";
import Header from "@/components/Header";
import { Loading } from "@/components/Loading";
import Message from "@/components/Message";
import SignOutButton from "@/features/auth/components/SignOutButton";
import { requireAuth } from "@/features/auth/libs/auth";
import { cachedFetchPublicUserDataById } from "@/features/auth/libs/cached-user-data";
import { leaveToTop } from "@/features/auth/libs/leave-to-top";
import CustomUrlForm from "@/features/settings/components/CustomUrlForm";
import SeeyouSoonDrawer from "@/features/settings/components/SeeyouSoonDrawer";
import UserSettingsForm from "@/features/settings/components/UserSettingsForm";
import { generateMetadata } from "@/libs/meta";
import { getUserAvatarUrl } from "@/libs/r2";

const settingsPageLoaderFn = createServerFn().handler(async () => {
  const { session } = await requireAuth();

  const userResult = await cachedFetchPublicUserDataById(session.user.id);
  if (!userResult.success || !userResult.data) {
    throw new Error("ユーザー情報の取得に失敗しました");
  }

  const userData = userResult.data;

  return {
    user: userData,
  };
});

export const Route = createFileRoute("/settings")({
  component: RouteComponent,
  pendingComponent: () => <Loading className="col-start-2 h-screen" />,
  errorComponent: ({ error }) => {
    return <Message message={error instanceof Error ? error.message : "設定の読み込みに失敗しました"} icon="error" />;
  },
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

function RouteComponent() {
  const { user: loggedInUser } = Route.useLoaderData();

  const [isDrawerOpen, setIsDrawerOpen] = useState(false);

  // セッションはサーバー側で破棄済み
  const handleDeleteSuccess = ({ isCleanupPending }: { isCleanupPending: boolean }) => {
    alert(isCleanupPending ? DELETED_WITH_PENDING_CLEANUP_MESSAGE : "アカウントの削除が完了しました。またね！");
    leaveToTop();
  };

  // 同意前のユーザーは名前が空で、公開ページもまだない。同意なしで名前などを登録できないよう、ログアウトと退会だけを表示する
  const isRegistered = Boolean(loggedInUser.termsAgreedAt && loggedInUser.privacyPolicyAgreedAt);

  const avatarUrl = loggedInUser.hasAvatar ? getUserAvatarUrl(loggedInUser.id, loggedInUser.avatarSetAt) : null;

  return (
    <div className="col-span-full grid grid-cols-subgrid gap-y-12 py-16">
      {isRegistered && <Header user={loggedInUser} sessionUserId={loggedInUser.id} />}

      {/* TODO: プランを追加したらプランもここで切り替えられるようにする */}
      <h1 className="col-start-2 text-4xl">設定</h1>
      {isRegistered && (
        <>
          <section className="col-start-2 flex flex-col gap-6">
            <h2 className="flex items-center gap-2 text-2xl">
              <IconSeedling className="size-6" />
              現在のプラン
            </h2>

            <div className="rounded-md border border-warm-black-25 bg-warm-white px-6 py-4">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <p className="text-lg">リビングプラン</p>
                  <p className="text-sm text-warm-black-50">ベーシックなプラン。ここはあなたのアルバム。</p>
                </div>

                <span className="break-keep">無料</span>
              </div>

              <p className="mt-4 flex items-center gap-2 border-warm-black-25 border-t border-dashed pt-4 text-sm">
                <IconCheck className="size-4" />
                <span>
                  最大<span className="mx-0.5 text-base">1000枚</span>まで投稿できます
                </span>
              </p>
            </div>
          </section>

          <section className="col-start-2 flex flex-col gap-6">
            <h2 className="flex items-center gap-2 text-2xl">
              <IconUser className="size-6" />
              ユーザー情報
            </h2>

            <UserSettingsForm
              user={{
                name: loggedInUser.name,
                avatarUrl,
              }}
            />
          </section>

          <section className="col-start-2 flex flex-col gap-6">
            <h2 className="flex items-center gap-2 text-2xl">
              <IconLayoutFilled className="size-6" />
              マイページ
            </h2>

            <CustomUrlForm userId={loggedInUser.id} currentCustomUrl={loggedInUser.customUrl} />
          </section>
        </>
      )}

      <section className="col-start-2 flex flex-col gap-6">
        <h2 className="flex items-center gap-2 text-2xl">
          <IconMoodMrrr className="size-6" />
          危険な操作
        </h2>

        <p className="mb-2 text-sm">アカウントを削除すると、投稿した画像やタグなどのデータがすべて削除されます。</p>

        <Button variant="danger" onClick={() => setIsDrawerOpen(true)}>
          アカウントを削除する
        </Button>

        <SeeyouSoonDrawer open={isDrawerOpen} onOpenChange={setIsDrawerOpen} onSuccess={handleDeleteSuccess} />
      </section>

      {isRegistered ? (
        <Footer className="col-start-2" mode="logged-in-user" sessionUserId={loggedInUser.id} />
      ) : (
        <>
          <SignOutButton className="col-start-2 mx-auto" />
          <Footer className="col-start-2" mode="developed-by" />
        </>
      )}
    </div>
  );
}
