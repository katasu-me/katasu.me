// @vitest-environment node
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runScheduledJobs } from "@/scheduled";
import { createUser, overrideMethod, queryRows, setupPlatform, withEnv } from "../../../../test/platform";
import { markAccountDeletion, retryPendingAccountDeletions } from "./account-deletion";

setupPlatform();

const HOUR = 60 * 60 * 1000;

const listImages = async () => (await env.IMAGES_R2_BUCKET.list()).objects.map(({ key }) => key);
const listMarks = async () => (await env.CACHE_KV.list()).keys.map(({ name }) => name);
const putImage = (userId: string) => env.IMAGES_R2_BUCKET.put(`images/${userId}/a.webp`, "x");

beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});

  await queryRows("DELETE FROM user");
  await Promise.all([
    ...(await listImages()).map((key) => env.IMAGES_R2_BUCKET.delete(key)),
    ...(await listMarks()).map((key) => env.CACHE_KV.delete(key)),
  ]);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("retryPendingAccountDeletions", () => {
  it("ユーザーが残っている目印では何も消さず、処理中でないと分かってから目印だけを片付ける", async () => {
    await createUser("alive");
    await putImage("alive");
    const mark = await markAccountDeletion("alive");

    await retryPendingAccountDeletions();
    expect(await listMarks()).toEqual([mark]);

    vi.useFakeTimers({ now: Date.now() + HOUR + 1000, toFake: ["Date"] });
    await retryPendingAccountDeletions();

    expect(await listMarks()).toEqual([]);
    expect(await listImages()).toEqual(["images/alive/a.webp"]);
  });

  it("目印が複数ページに分かれても、同じユーザーの目印が重複していても、すべて回収する", async () => {
    for (const userId of ["gone1", "gone2", "gone2", "gone3"]) {
      await putImage(userId);
      await markAccountDeletion(userId);
    }
    const kv = env.CACHE_KV;
    const list = vi.fn((options?: KVNamespaceListOptions) => kv.list({ ...options, limit: 1 }));

    await withEnv({ CACHE_KV: overrideMethod(kv, "list", list as typeof kv.list) }, retryPendingAccountDeletions);

    expect(list.mock.calls.length).toBeGreaterThanOrEqual(4);
    expect(await listMarks()).toEqual([]);
    expect(await listImages()).toEqual([]);
  });

  it("1人分の回収に失敗してもほかの人の分は進め、失敗した分は次の実行で回収する", async () => {
    await putImage("broken");
    await putImage("other");
    const brokenMark = await markAccountDeletion("broken");
    await markAccountDeletion("other");
    const bucket = env.IMAGES_R2_BUCKET;
    const brokenBucket = overrideMethod(bucket, "list", async (options) => {
      if (options?.prefix === "images/broken/") {
        throw new Error("R2 is unavailable");
      }
      return bucket.list(options);
    });

    await expect(withEnv({ IMAGES_R2_BUCKET: brokenBucket }, retryPendingAccountDeletions)).rejects.toThrow("1件");
    expect(await listMarks()).toEqual([brokenMark]);
    expect(await listImages()).toEqual(["images/broken/a.webp"]);

    await retryPendingAccountDeletions();
    expect(await listMarks()).toEqual([]);
    expect(await listImages()).toEqual([]);
  });

  it("ユーザーの有無を確認できないときは、何も消さずに次の実行へ回す", async () => {
    await createUser("unknown");
    await putImage("unknown");
    const mark = await markAccountDeletion("unknown");
    await queryRows("ALTER TABLE user RENAME TO user_broken");

    try {
      await expect(retryPendingAccountDeletions()).rejects.toThrow("1件");
    } finally {
      await queryRows("ALTER TABLE user_broken RENAME TO user");
    }

    expect(await listMarks()).toEqual([mark]);
    expect(await listImages()).toEqual(["images/unknown/a.webp"]);
  });
});

describe("runScheduledJobs", () => {
  it("期限切れデータの削除に失敗しても退会の回収は行い、失敗は実行履歴に残す", async () => {
    await putImage("gone");
    await markAccountDeletion("gone");
    await queryRows("ALTER TABLE verification RENAME TO verification_broken");

    try {
      await expect(runScheduledJobs()).rejects.toThrow("期限切れの認証データの削除に失敗しました");
    } finally {
      await queryRows("ALTER TABLE verification_broken RENAME TO verification");
    }

    expect(await listMarks()).toEqual([]);
    expect(await listImages()).toEqual([]);
  });
});
