import type { PublicUserData } from "@katasu.me/service-db";
import { cleanup, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { renderWithProviders } from "../../../test/render";
import Header from ".";

const USER = { id: "owner", name: "名前", customUrl: null, hasAvatar: false } as PublicUserData;

afterEach(cleanup);

describe("Header", () => {
  it("本人のページでは設定画面へ移動できる", () => {
    renderWithProviders(<Header user={USER} sessionUserId="owner" />);

    expect(screen.getByRole("link", { name: "設定" })).toHaveAttribute("href", "/settings");
  });

  it.each([["other"], [undefined]])("他人や未ログインの人(%s)には設定へのリンクを出さない", (sessionUserId) => {
    renderWithProviders(<Header user={USER} sessionUserId={sessionUserId} />);

    expect(screen.queryByRole("link", { name: "設定" })).not.toBeInTheDocument();
  });
});
