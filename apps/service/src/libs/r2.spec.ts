// @vitest-environment node
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { setupPlatform } from "../../test/platform";
import { deleteUserDataFromR2, generateR2Key, generateTempModerationKey, uploadAvatarImage } from "./r2";

setupPlatform();

const listKeys = async () => (await env.IMAGES_R2_BUCKET.list()).objects.map(({ key }) => key);

/** 1ページの件数を減らして、一覧が複数ページに分かれる状態にする */
function withSmallPages(r2: R2Bucket, limit: number): R2Bucket {
  return {
    list: (options: R2ListOptions) => r2.list({ ...options, limit }),
    delete: (keys: string | string[]) => r2.delete(keys),
  } as R2Bucket;
}

describe("deleteUserDataFromR2", () => {
  it("一覧が複数ページに分かれても、本人の画像とアバターをすべて削除し、他人のものは残す", async () => {
    const r2 = env.IMAGES_R2_BUCKET;
    const othersKeys = [generateR2Key("image", "user12", "a", "original"), generateR2Key("avatar", "user12")];

    await Promise.all([
      ...["a", "b", "c"].flatMap((id) => [
        r2.put(generateR2Key("image", "user1", id, "original"), "x"),
        r2.put(generateR2Key("image", "user1", id, "thumbnail"), "x"),
      ]),
      uploadAvatarImage(r2, { type: "avatar", imageBuffer: new ArrayBuffer(1), userId: "user1" }),
      ...othersKeys.map((key) => r2.put(key, "x")),
    ]);

    await deleteUserDataFromR2(withSmallPages(r2, 2), "user1");

    expect(await listKeys()).toEqual(othersKeys.sort());
  });

  it("画像もアバターもないユーザーでもエラーにならない", async () => {
    await expect(deleteUserDataFromR2(env.IMAGES_R2_BUCKET, "nobody")).resolves.toBeUndefined();
  });
});

describe("generateTempModerationKey", () => {
  it("moderationプレフィクス付きのキーを生成する", () => {
    expect(generateTempModerationKey("abc123")).toBe("moderation/abc123");
  });

  it("worker側と同じキーになるよう英数字・アンダースコア・ハイフン以外を除去する", () => {
    expect(generateTempModerationKey("ab/c.1_2-3")).toBe("moderation/abc1_2-3");
  });

  it("パストラバーサルになりうる文字列を無害化する", () => {
    expect(generateTempModerationKey("../../etc/passwd")).toBe("moderation/etcpasswd");
  });
});
