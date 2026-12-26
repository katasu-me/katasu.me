// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import { loginWithGoogle } from "../../../../test/google-login";
import { createUser, queryRows, setupPlatform } from "../../../../test/platform";
import { getAuth } from "./auth";
import { cleanupExpiredAuthRecords } from "./cleanup";

setupPlatform();

const NOW = new Date("2026-12-26T00:00:00.500Z");
const NOW_SECONDS = Math.floor(NOW.getTime() / 1000);

describe("cleanupExpiredAuthRecords", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("期限を過ぎた行だけを消し、期限ちょうどと期限前の行は残す", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    await createUser("cleanup");

    const expirations = { past: NOW_SECONDS - 1, just: NOW_SECONDS, future: NOW_SECONDS + 1 };
    for (const [id, expiresAt] of Object.entries(expirations)) {
      await queryRows(
        "INSERT INTO session (id, userId, token, expiresAt) VALUES (?1, 'cleanup', ?1, ?2)",
        id,
        expiresAt,
      );
      await queryRows(
        "INSERT INTO verification (id, identifier, value, expiresAt) VALUES (?1, ?1, '', ?2)",
        id,
        expiresAt,
      );
    }

    vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
    await cleanupExpiredAuthRecords();

    expect(await queryRows("SELECT id FROM session ORDER BY id")).toEqual([{ id: "future" }, { id: "just" }]);
    expect(await queryRows("SELECT id FROM verification ORDER BY id")).toEqual([{ id: "future" }, { id: "just" }]);
  });

  it("Better Authが保存した期限と同じ単位（秒）で比較し、ログイン中のセッションを消さない", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    await createUser("active");
    await queryRows(
      "INSERT INTO account (id, userId, accountId, providerId) VALUES ('active', 'active', 'google-active', 'google')",
    );
    await loginWithGoogle(getAuth(), { sub: "google-active", email: "active@example.com" });

    await cleanupExpiredAuthRecords();

    const [session] = await queryRows<{ type: string; expiresAt: number }>(
      "SELECT typeof(expiresAt) AS type, expiresAt FROM session WHERE userId = 'active'",
    );
    expect(session.type).toBe("integer");
    expect(session.expiresAt).toBeCloseTo(Date.now() / 1000 + 60 * 60 * 24 * 7, -2);
  });

  it("DBエラー時は、実行履歴に失敗として残るよう例外を投げる", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await queryRows("ALTER TABLE verification RENAME TO verification_broken");

    try {
      await expect(cleanupExpiredAuthRecords()).rejects.toThrow("期限切れの認証データの削除に失敗しました");
    } finally {
      await queryRows("ALTER TABLE verification_broken RENAME TO verification");
    }
  });
});
