import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "../../../../../test/render";
import SeeyouSoonDrawer from ".";

const deleteAccount = vi.fn<ComponentProps<typeof SeeyouSoonDrawer>["deleteAccount"]>();
const onSuccess = vi.fn();

function openAndSubmit(confirmation: string) {
  renderWithProviders(
    <SeeyouSoonDrawer deleteAccount={deleteAccount} onSuccess={onSuccess}>
      <button type="button">開く</button>
    </SeeyouSoonDrawer>,
  );
  fireEvent.click(screen.getByRole("button", { name: "開く" }));
  fireEvent.change(screen.getByRole("textbox"), { target: { value: confirmation } });
  fireEvent.click(screen.getByRole("button", { name: "削除する" }));
}

beforeEach(() => {
  deleteAccount.mockReset();
  onSuccess.mockReset();
});

afterEach(cleanup);

describe("SeeyouSoonDrawer", () => {
  it("確認の文言が違うときは送信せず、入力欄に結び付いたエラーを表示する", async () => {
    openAndSubmit("さよなら");

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("確認テキストが一致していません"));
    expect(screen.getByRole("textbox")).toHaveAccessibleDescription("確認テキストが一致していません");
    expect(screen.getByRole("textbox")).toHaveFocus();
    expect(deleteAccount).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    "文言が正しければ退会を実行し、残ったデータの有無(%s)と一緒に完了を伝える",
    async (isCleanupPending) => {
      deleteAccount.mockResolvedValue({ success: true, isCleanupPending });

      openAndSubmit("またね");

      await waitFor(() => expect(onSuccess).toHaveBeenCalledExactlyOnceWith({ isCleanupPending }));
      const [options] = deleteAccount.mock.calls[0];
      expect(options.data.get("confirmation")).toBe("またね");
    },
  );

  it.each([
    [
      "サーバーがエラーを返した",
      () => deleteAccount.mockResolvedValue({ success: false, error: "失敗の理由" }),
      "失敗の理由",
    ],
    ["通信に失敗した", () => deleteAccount.mockRejectedValue(new Error("network")), "時間をおいて再度お試しください"],
  ])("%sときは、退会済みと扱わずエラーを表示し、やり直せる", async (_, setup, message) => {
    setup();

    openAndSubmit("またね");

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(message));
    expect(onSuccess).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "削除する" })).toBeEnabled();
  });
});
