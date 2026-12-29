import type { PublicUserData } from "@katasu.me/service-db";
import { cleanup, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { renderWithProviders } from "../../../test/render";
import Header from ".";

const USER = { id: "owner", name: "名前", customUrl: null, hasAvatar: false } as PublicUserData;

async function openMenu(sessionUserId: string | undefined) {
  renderWithProviders(<Header user={USER} sessionUserId={sessionUserId} />);
  await userEvent.click(screen.getByRole("button", { name: "メニュー" }));
}

afterEach(cleanup);

describe("Header", () => {
  it("本人のページのメニューには、設定へのリンクだけを出す", async () => {
    await openMenu("owner");

    expect(screen.getByRole("menuitem", { name: "設定" })).toHaveAttribute("href", "/settings");
    expect(screen.queryByRole("menuitem", { name: "このユーザーを報告" })).not.toBeInTheDocument();
  });

  it.each([["other"], [undefined]])(
    "他人や未ログインの人(%s)には設定を出さず、報告のリンクにユーザーIDを含めない",
    async (sessionUserId) => {
      await openMenu(sessionUserId);

      expect(screen.queryByRole("menuitem", { name: "設定" })).not.toBeInTheDocument();
      expect(screen.getByRole("menuitem", { name: "このユーザーを報告" })).toHaveAttribute("href", "/report/user");
    },
  );
});
