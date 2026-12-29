import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { USER_PAGE_QUERY_KEY } from "@/features/gallery/server-fn/user-page";
import { renderWithProviders } from "../../../../../test/render";
import { deleteImageFn } from "../../server-fn/delete-image";
import RemoveButton from ".";

vi.mock("../../server-fn/delete-image", () => ({ deleteImageFn: vi.fn() }));

const deleteImage = vi.mocked(deleteImageFn);
const alertMock = vi.fn();

function clickRemove(options: { isConfirmed: boolean }) {
  vi.stubGlobal("confirm", () => options.isConfirmed);
  vi.stubGlobal("alert", alertMock);

  const { router, queryClient } = renderWithProviders(<RemoveButton imageId="image-1" />);
  const navigate = vi.spyOn(router, "navigate").mockResolvedValue(undefined);
  queryClient.setQueryData([USER_PAGE_QUERY_KEY, "owner"], "削除前の一覧");

  fireEvent.click(screen.getByRole("button", { name: "削除する" }));

  return { navigate, getCachedGallery: () => queryClient.getQueryData([USER_PAGE_QUERY_KEY, "owner"]) };
}

beforeEach(() => {
  deleteImage.mockReset();
  alertMock.mockReset();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("RemoveButton", () => {
  it("確認でキャンセルしたら削除しない", () => {
    const { navigate } = clickRemove({ isConfirmed: false });

    expect(deleteImage).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("削除できたら、古い一覧を捨ててユーザーページへ移動する", async () => {
    deleteImage.mockResolvedValue({ success: true, redirectTo: "/user/owner" });

    const { navigate, getCachedGallery } = clickRemove({ isConfirmed: true });

    await waitFor(() =>
      expect(navigate).toHaveBeenCalledWith(expect.objectContaining({ to: "/user/owner", replace: true })),
    );
    expect(deleteImage).toHaveBeenCalledWith({ data: { imageId: "image-1" } });
    expect(getCachedGallery()).toBeUndefined();
  });

  it.each([
    [
      "サーバーがエラーを返した",
      () => deleteImage.mockResolvedValue({ success: false, error: "理由" }),
      "画像の削除に失敗しました: 理由",
    ],
    ["通信に失敗した", () => deleteImage.mockRejectedValue(new Error("network")), "画像の削除に失敗しました"],
  ])("%sときは、移動せずエラーを表示し、やり直せる", async (_, setup, message) => {
    setup();

    const { navigate } = clickRemove({ isConfirmed: true });

    await waitFor(() => expect(alertMock).toHaveBeenCalledExactlyOnceWith(message));
    expect(navigate).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "削除する" })).toBeEnabled();
  });
});
