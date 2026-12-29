import { useSuspenseQuery } from "@tanstack/react-query";
import { ClientOnly, createFileRoute } from "@tanstack/react-router";
import { fallback, number, object, parse } from "valibot";
import { Loading } from "@/components/Loading";
import Message from "@/components/Message";
import TagLinks from "@/components/TagLinks";
import GalleryMasonry from "@/features/gallery/components/GalleryMasonry";
import GalleryRandom from "@/features/gallery/components/GalleryRandom";
import { GALLERY_ERROR_MESSAGE } from "@/features/gallery/constants/error";
import { toFrameImageProps } from "@/features/gallery/libs/convert";
import { processingRefetchInterval } from "@/features/gallery/libs/polling";
import { GalleryViewSchema } from "@/features/gallery/schemas/view";
import { userImageCountQueryOptions } from "@/features/gallery/server-fn/user-image-count";
import { userPageQueryOptions } from "@/features/gallery/server-fn/user-page";
import ImageDropArea from "@/features/image-upload/components/ImageDropArea";
import { generateMetadata } from "@/libs/meta";
import { getUserAvatarUrl } from "@/libs/r2";

const searchParamsSchema = object({
  view: fallback(GalleryViewSchema, "timeline"),
  page: fallback(number(), 1),
});

export const Route = createFileRoute("/user/_layout/$userSlug/")({
  component: RouteComponent,
  errorComponent: ({ error }) => {
    const message = error instanceof Error ? error.message : undefined;
    return <Message message={message ?? GALLERY_ERROR_MESSAGE.IMAGE_FETCH_FAILED} icon="error" />;
  },
  validateSearch: (search) => parse(searchParamsSchema, search),
  loaderDeps: ({ search: { view, page } }) => ({ view, page }),
  loader: async ({ deps, context }) => {
    const isOwner = context.user.id === context.sessionUserId;

    await Promise.all([
      context.queryClient.ensureQueryData(
        userPageQueryOptions({
          view: deps.view,
          userId: context.user.id,
          page: deps.page,
        }),
      ),
      context.queryClient.ensureQueryData(userImageCountQueryOptions(context.user.id, isOwner)),
    ]);

    return {
      user: context.user,
      sessionUserId: context.sessionUserId,
    };
  },
  head: ({ match }) => {
    const { user } = match.context;
    const imageUrl = user.hasAvatar ? getUserAvatarUrl(user.id, user.avatarSetAt) : undefined;

    return {
      meta: generateMetadata({
        pageTitle: user.name,
        imageUrl,
        twitterCard: "summary",
        path: `/user/${user.customUrl || user.id}`,
        noindex: false, // ユーザーページはインデックスする
      }),
    };
  },
});

function RouteComponent() {
  const { user, sessionUserId } = Route.useLoaderData();
  const { view, page } = Route.useSearch();
  const isOwner = user.id === sessionUserId;

  const { data } = useSuspenseQuery({
    ...userPageQueryOptions({
      view,
      userId: user.id,
      page,
    }),
    refetchInterval: processingRefetchInterval(isOwner),
  });
  const { data: totalImageCount } = useSuspenseQuery(userImageCountQueryOptions(user.id, isOwner));

  const userSlug = user.customUrl || user.id;
  const frameImages = data.images ? data.images.map((image) => toFrameImageProps(image, "thumbnail", userSlug)) : [];

  return (
    <div className="col-span-full grid grid-cols-subgrid gap-y-8">
      {data.tags && <TagLinks className="col-start-2" tags={data.tags} userSlug={userSlug} />}

      {isOwner && (
        <div className="col-start-2">
          <ImageDropArea
            title="あたらしい画像を投稿する"
            counter={{
              total: totalImageCount,
              max: user.plan.maxPhotos,
            }}
          />
        </div>
      )}

      {view === "timeline" ? (
        <GalleryMasonry
          className="col-start-2"
          images={frameImages}
          totalImageCount={totalImageCount}
          currentPage={page}
        />
      ) : (
        <ClientOnly fallback={<Loading className="col-start-2 h-[50vh]" />}>
          <GalleryRandom
            fetchOptions={{
              type: "user",
              userId: user.id,
            }}
            userSlug={userSlug}
          />
        </ClientOnly>
      )}
    </div>
  );
}
