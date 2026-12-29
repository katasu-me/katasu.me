import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "../../../../../test/render";
import { deleteAccountFn } from "../../server-fn/delete-account";
import SeeyouSoonDrawer from ".";

vi.mock("../../server-fn/delete-account", () => ({ deleteAccountFn: vi.fn() }));

const deleteAccount = vi.mocked(deleteAccountFn);
const onSuccess = vi.fn();

function renderAndFill(confirmation: string) {
  renderWithProviders(<SeeyouSoonDrawer open onOpenChange={() => {}} onSuccess={onSuccess} />);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: confirmation } });

  return screen.getByRole("button", { name: "削除する" });
}

beforeEach(() => {
  deleteAccount.mockReset();
  onSuccess.mockReset();
});

afterEach(cleanup);

describe("SeeyouSoonDrawer", () => {
  it("確認の文言が違うときは、削除を実行できない", () => {
    const button = renderAndFill("さよなら");

    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(deleteAccount).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    "文言が正しければ退会を実行し、残ったデータの有無(%s)と一緒に完了を伝える",
    async (isCleanupPending) => {
      deleteAccount.mockResolvedValue({ success: true, isCleanupPending });

      fireEvent.click(renderAndFill("またね"));

      await waitFor(() => expect(onSuccess).toHaveBeenCalledExactlyOnceWith({ isCleanupPending }));
      const data = deleteAccount.mock.calls[0][0].data as FormData;
      expect(data.get("confirmation")).toBe("またね");
    },
  );

  it.each([
    [
      "サーバーがエラーを返した",
      () => deleteAccount.mockResolvedValue({ success: false, error: "失敗の理由" }),
      "失敗の理由",
    ],
    ["通信に失敗した", () => deleteAccount.mockRejectedValue(new Error("network")), /時間をおいて再度お試しください/],
  ])("%sときは、退会済みと扱わずエラーを表示し、やり直せる", async (_, setup, message) => {
    setup();

    fireEvent.click(renderAndFill("またね"));

    await waitFor(() => expect(screen.getByText(message)).toBeInTheDocument());
    expect(onSuccess).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "削除する" })).toBeEnabled();
  });
});
