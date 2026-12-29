// @vitest-environment node
import { env } from "cloudflare:workers";
import { isRedirect } from "@tanstack/react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getAuth } from "@/features/auth/libs/auth";
import { createLoggedInUser } from "../../../../test/google-login";
import { overrideMethod, queryRows, setupPlatform, withEnv } from "../../../../test/platform";
import { runInRequest } from "../../../../test/server-fn";
import { signupAction } from "./signup";

vi.mock("@tanstack/react-start", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createServerFn: (await import("../../../../test/server-fn")).createServerFn,
}));

setupPlatform();

let userId: string;

const signup = (cookie: string, consents: string[] = ["agreeToTerms", "agreeToPrivacy"]) => {
  const data = new FormData();
  data.append("username", "新しい名前");
  for (const consent of consents) {
    data.append(consent, "on");
  }

  return runInRequest(cookie, () => signupAction({ data }));
};

const getConsents = async () => {
  const [row] = await queryRows("SELECT name, termsAgreedAt, privacyPolicyAgreedAt FROM user WHERE id = ?", userId);
  return row;
};

describe("signupAction", () => {
  let cookie: string;

  beforeEach(async () => {
    userId = `pending-${crypto.randomUUID()}`;
    cookie = await createLoggedInUser(getAuth(), userId);
    await queryRows(
      "UPDATE user SET name = '', termsAgreedAt = NULL, privacyPolicyAgreedAt = NULL WHERE id = ?",
      userId,
    );
  });

  it("新規登録の停止中でも、同意前のユーザーは同意を記録して登録を完了できる", async () => {
    const { thrown } = await signup(cookie);

    expect(isRedirect(thrown)).toBe(true);
    expect(await getConsents()).toEqual({
      name: "新しい名前",
      termsAgreedAt: expect.any(Number),
      privacyPolicyAgreedAt: expect.any(Number),
    });
  });

  it.each([[["agreeToTerms"]], [["agreeToPrivacy"]]])("片方の同意（%s）だけでは登録できない", async (consents) => {
    const { thrown } = await signup(cookie, consents);

    expect(thrown).toBeInstanceOf(Error);
    expect(await getConsents()).toEqual({ name: "", termsAgreedAt: null, privacyPolicyAgreedAt: null });
  });

  it("同意を保存できなかったときは、完了扱いにせずエラーを返す", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await queryRows("CREATE TRIGGER fail_update BEFORE UPDATE ON user BEGIN SELECT RAISE(ABORT, 'failed'); END");

    try {
      const { result, thrown } = await signup(cookie);

      expect(thrown).toBeUndefined();
      expect(result).toEqual({ success: false, error: "新規登録中にエラーが発生しました" });
      expect(await getConsents()).toEqual({ name: "", termsAgreedAt: null, privacyPolicyAgreedAt: null });
    } finally {
      await queryRows("DROP TRIGGER fail_update");
    }
  });

  it("回数制限を超えたときは、同意を記録しない", async () => {
    const limiter = overrideMethod(env.ACTIONS_RATE_LIMITER, "limit", async () => ({ success: false }));
    const { result } = await withEnv({ ACTIONS_RATE_LIMITER: limiter }, () => signup(cookie));

    expect(result).toMatchObject({ success: false });
    expect(await getConsents()).toMatchObject({ termsAgreedAt: null, privacyPolicyAgreedAt: null });
  });
});
