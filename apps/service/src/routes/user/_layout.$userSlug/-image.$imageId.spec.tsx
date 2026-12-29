import { QueryClient } from "@tanstack/react-query";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { imagePageQueryOptions } from "@/features/image-view/server-fn/image-page";
import { renderWithProviders } from "../../../../test/render";
import { Route } from "./image.$imageId";

/** pageOwnerのページのURLで、imageOwnerの画像を開く */
function renderImagePage(ids: { sessionUserId?: string; pageOwner: string; imageOwner: string }) {
  const image = {
    id: "image-1",
    userId: ids.imageOwner,
    width: 1,
    height: 1,
    title: "画像",
    status: "published",
    thumbhash: null,
    tags: [],
  };

  vi.spyOn(Route, "useParams").mockReturnValue({ userSlug: ids.pageOwner, imageId: image.id });
  vi.spyOn(Route, "useLoaderData").mockReturnValue({
    image,
    user: { id: ids.pageOwner, name: "名前", customUrl: null },
    sessionUserId: ids.sessionUserId,
  } as never);

  const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY } } });
  queryClient.setQueryData(imagePageQueryOptions({ imageId: image.id }).queryKey, { image } as never);

  const Page = Route.options.component;
  renderWithProviders(Page && <Page />, queryClient);

  return {
    canRemove: screen.queryByRole("button", { name: "削除する" }) !== null,
    canReport: screen.queryByRole("link", { name: "この画像を報告" }) !== null,
  };
}

beforeEach(() => {
  vi.stubEnv("VITE_IMAGE_R2_URL", "https://images.example.com");
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("画像詳細ページ", () => {
  it.each([
    ["自分の画像", { sessionUserId: "me", pageOwner: "me", imageOwner: "me" }, true],
    ["他人の画像", { sessionUserId: "me", pageOwner: "other", imageOwner: "other" }, false],
    ["自分のページのURLで開いた他人の画像", { sessionUserId: "me", pageOwner: "me", imageOwner: "other" }, false],
    ["未ログインで開いた画像", { pageOwner: "other", imageOwner: "other" }, false],
  ])("%s: 本人の画像だけ削除でき、それ以外は報告できる", (_, ids, isOwn) => {
    expect(renderImagePage(ids)).toEqual({ canRemove: isOwn, canReport: !isOwn });
  });
});
