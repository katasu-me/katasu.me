// @vitest-environment node
import { env } from "cloudflare:workers";
import { isRedirect } from "@tanstack/react-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getAuth, requireAuth } from "@/features/auth/libs/auth";
import { CACHE_KEYS, getCached, invalidateCache } from "@/libs/cache";
import { createLoggedInUser } from "../../../../test/google-login";
import { queryRows, setupPlatform, withBrokenBucket } from "../../../../test/platform";
import { runInRequest } from "../../../../test/server-fn";
import { deleteAccountFn } from "./delete-account";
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
});

describe("deleteAccountFn", () => {
  it("退会すると、本人のデータはD1・R2・KVのどこにも残らず、他人のデータは残る", async () => {
    const cookie = await createActiveUser("leaver");
    await createActiveUser("stayer");
    const stayerKeys = await listKeys("stayer");
    expect(await listKeys("leaver")).toHaveLength(8);

    const { result } = await deleteAccount(cookie);

    expect(result).toEqual({ success: true });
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

  it("退会処理の最中に公開された画像も残さない", async () => {
    const cookie = await createActiveUser("racing");
    const bucket = env.IMAGES_R2_BUCKET;
    let isPublished = false;

    // 最初の一覧取得の直後に、並行していた公開処理が画像を置いた状態を再現する
    const racingBucket = new Proxy(bucket, {
      get: (target, key) =>
        key === "list"
          ? async (options: R2ListOptions) => {
              const page = await target.list(options);
              if (!isPublished) {
                isPublished = true;
                await target.put("images/racing/late.webp", "late");
              }
              return page;
            }
          : Reflect.get(target, key),
    });

    Object.assign(env, { IMAGES_R2_BUCKET: racingBucket });
    try {
      const { result } = await deleteAccount(cookie);
      expect(result).toEqual({ success: true });
    } finally {
      Object.assign(env, { IMAGES_R2_BUCKET: bucket });
    }

    expect(isPublished).toBe(true);
    expect(await listKeys("racing")).toEqual([]);
  });

  it("画像を削除できなかったら退会を完了させず、ログインしたままやり直せる", async () => {
    const cookie = await createActiveUser("retry");

    const failed = await withBrokenBucket("delete", () => deleteAccount(cookie));

    expect(failed.result).toMatchObject({ success: false });
    expect(failed.setCookies).toEqual([]);
    expect(await countRows("retry")).toMatchObject({ user: 1, session: 1 });

    const retried = await deleteAccount(cookie);

    expect(retried.result).toEqual({ success: true });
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
