// @vitest-environment node
import { env } from "cloudflare:workers";
import { isRedirect } from "@tanstack/react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getAuth, requireAuth } from "@/features/auth/libs/auth";
import { CACHE_KEYS, getCached, invalidateCache } from "@/libs/cache";
import { runScheduledJobs } from "@/scheduled";
import { createLoggedInUser } from "../../../../test/google-login";
import {
  overrideMethod,
  queryRows,
  setupPlatform,
  withBrokenBucket,
  withBrokenKV,
  withEnv,
  withUndeletableTable,
} from "../../../../test/platform";
import { runInRequest } from "../../../../test/server-fn";
import { deleteAccountFn } from "./delete-account";
import { updateCustomUrlFn } from "./update-custom-url";
import { updateUserSettingsFn } from "./update-user-settings";

vi.mock("@tanstack/react-start", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createServerFn: (await import("../../../../test/server-fn")).createServerFn,
}));

setupPlatform();

const toFormData = (values: Record<string, string>) => {
  const formData = new FormData();
  for (const [key, value] of Object.entries(values)) {
    formData.append(key, value);
  }
  return formData;
};

const listKeys = async (userId: string) => {
  const [{ objects }, { keys }] = await Promise.all([env.IMAGES_R2_BUCKET.list(), env.CACHE_KV.list()]);
  return [...objects.map(({ key }) => key), ...keys.map(({ name }) => name)].filter((key) => key.includes(userId));
};

/** 画像・タグ・アバター・キャッシュを持つユーザーを作る */
async function createActiveUser(id: string): Promise<string> {
  const cookie = await createLoggedInUser(getAuth(), id);

  await queryRows("INSERT INTO tag (id, name, user_id) VALUES (?1, 'タグ', ?2)", `tag-${id}`, id);
  await queryRows(
    "INSERT INTO image (id, user_id, width, height, title, status, created_at) VALUES (?1, ?2, 1, 1, '画像', 'published', 1)",
    `image-${id}`,
    id,
  );
  await queryRows("INSERT INTO image_tag (image_id, tag_id) VALUES (?1, ?2)", `image-${id}`, `tag-${id}`);
  await queryRows("UPDATE user SET avatarSetAt = 1 WHERE id = ?", id);

  await Promise.all([
    env.IMAGES_R2_BUCKET.put(`avatars/${id}.webp`, "avatar"),
    env.IMAGES_R2_BUCKET.put(`images/${id}/image-${id}.webp`, "original"),
    env.IMAGES_R2_BUCKET.put(`images/${id}/image-${id}_thumbnail.webp`, "thumbnail"),
    ...Object.values(CACHE_KEYS).map((toKey) => getCached(env.CACHE_KV, toKey(id), async () => ({ name: id }))),
  ]);
  await invalidateCache(env.CACHE_KV, CACHE_KEYS.userTagsByName(id));

  return cookie;
}

const countRows = async (userId: string) => {
  const [counts] = await queryRows(
    `SELECT (SELECT count(*) FROM user WHERE id = ?1) AS user,
      (SELECT count(*) FROM account WHERE userId = ?1) AS account,
      (SELECT count(*) FROM session WHERE userId = ?1) AS session,
      (SELECT count(*) FROM image WHERE user_id = ?1) AS image,
      (SELECT count(*) FROM tag WHERE user_id = ?1) AS tag,
      (SELECT count(*) FROM image_tag WHERE tag_id = 'tag-' || ?1) AS imageTag`,
    userId,
  );
  return counts;
};

const deleteAccount = (cookie: string, confirmation = "またね") =>
  runInRequest(cookie, () => deleteAccountFn({ data: toFormData({ confirmation }) }));

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe("deleteAccountFn", () => {
  it("退会すると、本人のデータはD1・R2・KVのどこにも残らず、他人のデータは残る", async () => {
    const cookie = await createActiveUser("leaver");
    await createActiveUser("stayer");
    const stayerKeys = await listKeys("stayer");
    expect(await listKeys("leaver")).toHaveLength(8);

    const { result } = await deleteAccount(cookie);

    expect(result).toEqual({ success: true, isCleanupPending: false });
    expect(await countRows("leaver")).toEqual({ user: 0, account: 0, session: 0, image: 0, tag: 0, imageTag: 0 });
    expect(await listKeys("leaver")).toEqual([]);
    expect(await countRows("stayer")).toEqual({ user: 1, account: 1, session: 1, image: 1, tag: 1, imageTag: 1 });
    expect(await listKeys("stayer")).toEqual(stayerKeys);
  });

  it("退会するとログアウトされ、手元に残した古いCookieでも操作できない", async () => {
    const cookie = await createActiveUser("signed-out");

    const { setCookies } = await deleteAccount(cookie);

    expect(setCookies).toContainEqual(expect.stringMatching(/^better-auth\.session_token=;.*Max-Age=0/));

    const { thrown } = await runInRequest(cookie, () => requireAuth());
    expect(isRedirect(thrown)).toBe(true);

    const secondAttempt = await deleteAccount(cookie);
    expect(secondAttempt.result).toBeUndefined();
    expect(isRedirect(secondAttempt.thrown)).toBe(true);
  });

  it("確認の文言が違うときは何も消さない", async () => {
    const cookie = await createActiveUser("typo");
    const keys = await listKeys("typo");

    const { result, thrown } = await deleteAccount(cookie, "さよなら");

    expect(result).toBeUndefined();
    expect(thrown).toBeInstanceOf(Error);
    expect(await countRows("typo")).toMatchObject({ user: 1, image: 1 });
    expect(await listKeys("typo")).toEqual(keys);
  });

  /** 最初の一覧取得の直後に公開処理が画像を置き、2回目以降の一覧取得の結果を差し替えられるR2 */
  function createRacingBucket(userId: string, onSecondList: () => void = () => {}) {
    const bucket = env.IMAGES_R2_BUCKET;
    let count = 0;

    return overrideMethod(bucket, "list", async (options) => {
      count++;

      if (count > 1) {
        onSecondList();
        return bucket.list(options);
      }

      const page = await bucket.list(options);
      await bucket.put(`images/${userId}/late.webp`, "late");
      return page;
    });
  }

  it("退会処理の最中に公開された画像も残さない", async () => {
    const cookie = await createActiveUser("racing");

    const { result } = await withEnv({ IMAGES_R2_BUCKET: createRacingBucket("racing") }, () => deleteAccount(cookie));

    expect(result).toEqual({ success: true, isCleanupPending: false });
    expect(await listKeys("racing")).toEqual([]);
  });

  it("退会後に残った画像を消しきれなかったら、そのことを伝え、次の定期実行で回収する", async () => {
    const cookie = await createActiveUser("late");
    await createActiveUser("neighbor");
    const neighborKeys = await listKeys("neighbor");
    const bucket = createRacingBucket("late", () => {
      throw new Error("R2 is unavailable");
    });

    const { result, setCookies } = await withEnv({ IMAGES_R2_BUCKET: bucket }, () => deleteAccount(cookie));

    expect(result).toEqual({ success: true, isCleanupPending: true });
    expect(setCookies).toContainEqual(expect.stringMatching(/^better-auth\.session_token=;.*Max-Age=0/));
    expect(await countRows("late")).toMatchObject({ user: 0, session: 0 });
    expect(await listKeys("late")).toEqual([
      "images/late/late.webp",
      expect.stringMatching(/^pending-account-deletion:late:/),
    ]);

    await runScheduledJobs();

    expect(await listKeys("late")).toEqual([]);
    expect(await listKeys("neighbor")).toEqual(neighborKeys);
  });

  it("退会後にキャッシュを消しきれなかったら、次の定期実行で回収する", async () => {
    const cookie = await createActiveUser("kv-error");

    const { result } = await withBrokenKV("delete", () => deleteAccount(cookie));

    expect(result).toEqual({ success: true, isCleanupPending: true });
    expect((await listKeys("kv-error")).some((key) => key.startsWith("cache:"))).toBe(true);

    await runScheduledJobs();

    expect(await listKeys("kv-error")).toEqual([]);
  });

  it("回収の手がかりを保存できなかったら、何も消さずに退会を中止する", async () => {
    const cookie = await createActiveUser("no-mark");
    const keys = await listKeys("no-mark");

    const { result, setCookies } = await withBrokenKV("put", () => deleteAccount(cookie));

    expect(result).toMatchObject({ success: false });
    expect(setCookies).toEqual([]);
    expect(await countRows("no-mark")).toMatchObject({ user: 1, session: 1, image: 1 });
    expect(await listKeys("no-mark")).toEqual(keys);
  });

  it("DBの削除に失敗したら退会を中止し、回収の対象にも残さない", async () => {
    const cookie = await createActiveUser("db-error");

    const { result } = await withUndeletableTable("user", () => deleteAccount(cookie));

    expect(result).toMatchObject({ success: false });
    expect(await countRows("db-error")).toMatchObject({ user: 1, session: 1, image: 1 });
    expect((await listKeys("db-error")).filter((key) => key.startsWith("pending-"))).toEqual([]);
  });

  it("画像を削除できなかったら退会を完了させず、ログインしたままやり直せる", async () => {
    const cookie = await createActiveUser("retry");

    const failed = await withBrokenBucket("delete", () => deleteAccount(cookie));

    expect(failed.result).toMatchObject({ success: false });
    expect(failed.setCookies).toEqual([]);
    expect(await countRows("retry")).toMatchObject({ user: 1, session: 1, image: 1 });
    expect((await listKeys("retry")).filter((key) => key.startsWith("pending-"))).toEqual([]);

    const retried = await deleteAccount(cookie);

    expect(retried.result).toEqual({ success: true, isCleanupPending: false });
    expect(await listKeys("retry")).toEqual([]);
  });
});

describe("updateUserSettingsFn", () => {
  const removeAvatar = (cookie: string, username: string) =>
    runInRequest(cookie, () => updateUserSettingsFn({ data: toFormData({ username, removeAvatar: "true" }) }));

  it("アバターを外すと、画像そのものも削除される", async () => {
    const cookie = await createActiveUser("no-avatar");

    const { result } = await removeAvatar(cookie, "名前");

    expect(result).toEqual({ success: true });
    expect(await env.IMAGES_R2_BUCKET.head("avatars/no-avatar.webp")).toBeNull();
    expect(await env.IMAGES_R2_BUCKET.head("images/no-avatar/image-no-avatar.webp")).not.toBeNull();
    expect(await queryRows("SELECT name, avatarSetAt FROM user WHERE id = 'no-avatar'")).toEqual([
      { name: "名前", avatarSetAt: null },
    ]);
  });

  it("アバター画像を削除できなかったら、未設定と偽らずエラーを返す", async () => {
    const cookie = await createActiveUser("avatar-error");

    const { result } = await withBrokenBucket("delete", () => removeAvatar(cookie, "名前"));

    expect(result).toEqual({ success: false, error: "アバター画像の削除に失敗しました" });
    expect(await queryRows("SELECT avatarSetAt FROM user WHERE id = 'avatar-error'")).toEqual([{ avatarSetAt: 1 }]);
  });
});

describe("updateCustomUrlFn", () => {
  const updateCustomUrl = (cookie: string, customUrl: string) =>
    runInRequest(cookie, () => updateCustomUrlFn({ data: { customUrl } }));

  const getCustomUrl = async (userId: string) => {
    const [row] = await queryRows<{ customUrl: string | null }>("SELECT customUrl FROM user WHERE id = ?", userId);
    return row?.customUrl;
  };

  it("カスタムURLを保存できる", async () => {
    const cookie = await createActiveUser("url-saved");

    const { result } = await updateCustomUrl(cookie, "saved-url");

    expect(result).toEqual({ success: true });
    expect(await getCustomUrl("url-saved")).toBe("saved-url");
  });

  it("DBの更新に失敗したら、成功と偽らずエラーを返し、元のURLを保つ", async () => {
    const cookie = await createActiveUser("url-error");
    await updateCustomUrl(cookie, "before-url");
    await queryRows("CREATE TRIGGER fail_update BEFORE UPDATE ON user BEGIN SELECT RAISE(ABORT, 'secret detail'); END");

    try {
      const { result } = await updateCustomUrl(cookie, "after-url");

      expect(result).toEqual({ success: false, error: "カスタムURLの更新中にエラーが発生しました" });
      expect(await getCustomUrl("url-error")).toBe("before-url");
    } finally {
      await queryRows("DROP TRIGGER fail_update");
    }
  });

  it("空き確認の直後に他人が同じURLを取得したら、エラーを返す", async () => {
    const cookie = await createActiveUser("url-loser");
    await createActiveUser("url-winner");
    // 更新の直前に他人が取得した状態を、一意制約の違反として再現する
    await queryRows(
      `CREATE TRIGGER take_url BEFORE UPDATE OF customUrl ON user WHEN NEW.id = 'url-loser'
        BEGIN UPDATE user SET customUrl = NEW.customUrl WHERE id = 'url-winner'; END`,
    );

    try {
      const { result } = await updateCustomUrl(cookie, "contested");

      expect(result).toEqual({ success: false, error: "カスタムURLの更新中にエラーが発生しました" });
      expect(await getCustomUrl("url-loser")).toBeNull();
    } finally {
      await queryRows("DROP TRIGGER take_url");
    }
  });
});
