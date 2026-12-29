// @vitest-environment node
import { expect, it, vi } from "vitest";
import { createAuthRequest } from "../../../../test/google-login";
import { setupPlatform } from "../../../../test/platform";
import { getAuth } from "./auth";

// Better Authの回数制限は本番環境でだけ有効になり、読み込み時に判定される
vi.hoisted(() => {
  process.env.NODE_ENV = "production";
});

setupPlatform();

it("接続元の情報を保存しなくても、ログイン試行の回数制限はIPアドレスごとに効く", async () => {
  const signIn = async (ip: string) => {
    const request = createAuthRequest("/sign-in/social", { body: { provider: "google", callbackURL: "/" } });
    request.headers.set("x-forwarded-for", ip);
    return (await getAuth().handler(request)).status;
  };

  expect([await signIn("203.0.113.1"), await signIn("203.0.113.1"), await signIn("203.0.113.1")]).toEqual([
    200, 200, 200,
  ]);
  expect(await signIn("203.0.113.1")).toBe(429);
  expect(await signIn("203.0.113.2")).toBe(200);
});
