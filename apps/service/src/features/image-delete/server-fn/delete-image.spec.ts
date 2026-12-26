// @vitest-environment node
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getAuth } from "@/features/auth/libs/auth";
import { createLoggedInUser } from "../../../../test/google-login";
import { queryRows, setupPlatform, withBrokenBucket } from "../../../../test/platform";
import { runInRequest } from "../../../../test/server-fn";
import { deleteImageFn } from "./delete-image";

vi.mock("@tanstack/react-start", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createServerFn: (await import("../../../../test/server-fn")).createServerFn,
}));

setupPlatform();

let cookie: string;

async function createImage(id: string, userId: string, tagIds: string[]) {
  await queryRows(
    "INSERT INTO image (id, user_id, width, height, title, status, created_at) VALUES (?1, ?2, 1, 1, '画像', 'published', 1)",
    id,
    userId,
  );
  for (const tagId of tagIds) {
    await queryRows("INSERT INTO image_tag (image_id, tag_id) VALUES (?1, ?2)", id, tagId);
  }
  await env.IMAGES_R2_BUCKET.put(`images/${userId}/${id}.webp`, "original");
  await env.IMAGES_R2_BUCKET.put(`images/${userId}/${id}_thumbnail.webp`, "thumbnail");
}

const createTag = (id: string, userId: string, hiddenAt: number | null = null) =>
  queryRows("INSERT INTO tag (id, name, user_id, hidden_at) VALUES (?1, ?1, ?2, ?3)", id, userId, hiddenAt);

const getIds = async (table: "tag" | "image", userId: string) => {
  const rows = await queryRows<{ id: string }>(`SELECT id FROM ${table} WHERE user_id = ? ORDER BY id`, userId);
  return rows.map(({ id }) => id);
};

const listFiles = async (userId: string) => {
  const { objects } = await env.IMAGES_R2_BUCKET.list({ prefix: `images/${userId}/` });
  return objects.map(({ key }) => key);
};

/** R2の削除を、呼ばれた順番（1始まり）に応じて差し替えて処理を実行する */
async function withDeleteHook<T>(
  hook: (count: number, bucket: R2Bucket) => Promise<void>,
  callback: () => Promise<T>,
): Promise<T> {
  const bucket = env.IMAGES_R2_BUCKET;
  let count = 0;

  const hookedBucket = {
    delete: async (key: string) => {
      count++;
      await hook(count, bucket);
      await bucket.delete(key);
    },
  };

  Object.assign(env, { IMAGES_R2_BUCKET: hookedBucket });

  try {
    return await callback();
  } finally {
    Object.assign(env, { IMAGES_R2_BUCKET: bucket });
  }
}

const deleteImage = (imageId: string) => runInRequest(cookie, () => deleteImageFn({ data: { imageId } }));

beforeAll(async () => {
  cookie = await createLoggedInUser(getAuth(), "owner");
  await createLoggedInUser(getAuth(), "other");
});

beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  await queryRows("DELETE FROM image");
  await queryRows("DELETE FROM tag");

  await createTag("only", "owner");
  await createTag("shared", "owner");
  await createTag("unused", "owner");
  await createTag("hidden", "owner", 1);
  await createTag("other-tag", "other");
  await createImage("target", "owner", ["only", "shared", "hidden"]);
  await createImage("sibling", "owner", ["shared"]);
  await createImage("other-image", "other", ["other-tag"]);
});

describe("deleteImageFn", () => {
  it("画像を削除すると、その画像だけで使われていたタグも削除される", async () => {
    const { result } = await deleteImage("target");

    expect(result).toEqual({ success: true, redirectTo: "/user/owner" });
    expect(await getIds("image", "owner")).toEqual(["sibling"]);
    // 他の画像で使用中のタグ、削除と無関係なタグ、運営が非表示にしたタグ（同名で作り直して公開できてしまうため）は残す
    expect(await getIds("tag", "owner")).toEqual(["hidden", "shared", "unused"]);
    expect(await getIds("tag", "other")).toEqual(["other-tag"]);
    expect(await listFiles("owner")).toEqual(["images/owner/sibling.webp", "images/owner/sibling_thumbnail.webp"]);
  });

  it("他人の画像を指定しても、画像もタグも削除されない", async () => {
    const { result } = await deleteImage("other-image");

    expect(result).toMatchObject({ success: false });
    expect(await getIds("image", "other")).toEqual(["other-image"]);
    expect(await getIds("tag", "other")).toEqual(["other-tag"]);
    expect(await listFiles("other")).toEqual([
      "images/other/other-image.webp",
      "images/other/other-image_thumbnail.webp",
    ]);
  });

  it("画像ファイルを削除できなかったら行を残し、もう一度削除すれば公開画像も消える", async () => {
    const { result } = await withBrokenBucket("delete", () => deleteImage("target"));

    expect(result).toEqual({ success: false, error: "画像ファイルの削除に失敗しました" });
    expect(await getIds("image", "owner")).toEqual(["sibling", "target"]);
    expect(await getIds("tag", "owner")).toContain("only");
    expect(await listFiles("owner")).toContain("images/owner/target.webp");

    const retried = await deleteImage("target");

    expect(retried.result).toMatchObject({ success: true });
    expect(await getIds("image", "owner")).toEqual(["sibling"]);
    expect(await listFiles("owner")).not.toContain("images/owner/target.webp");
  });

  it("削除と並行して公開処理が画像を置いても、公開されたまま残らない", async () => {
    // 原寸とサムネイルを削除した後（3回目の削除の直前）に置かれた状態を再現する
    const { result } = await withDeleteHook(
      async (count, bucket) => {
        if (count === 3) {
          await bucket.put("images/owner/target.webp", "late");
        }
      },
      () => deleteImage("target"),
    );

    expect(result).toMatchObject({ success: true });
    expect(await listFiles("owner")).not.toContain("images/owner/target.webp");
  });

  it("並行して置かれた画像を回収できなかったら成功と偽らず、行がなくてもやり直しで消える", async () => {
    let latePut: Promise<unknown> | undefined;
    const { result } = await withDeleteHook(
      async (count, bucket) => {
        if (count >= 3) {
          latePut ??= bucket.put("images/owner/target.webp", "late");
          await latePut;
          throw new Error("R2 is unavailable");
        }
      },
      () => deleteImage("target"),
    );

    expect(result).toEqual({ success: false, error: "画像ファイルの削除に失敗しました" });
    expect(await listFiles("owner")).toContain("images/owner/target.webp");

    await deleteImage("target");

    expect(await listFiles("owner")).not.toContain("images/owner/target.webp");
  });

  it("DBの削除に失敗したら、タグだけが消えた状態にせず、もう一度削除できる", async () => {
    await queryRows(
      "CREATE TRIGGER fail_delete BEFORE DELETE ON image BEGIN SELECT RAISE(ABORT, 'secret detail'); END",
    );

    try {
      const { result } = await deleteImage("target");

      expect(result).toMatchObject({ success: false });
      expect(JSON.stringify(result)).not.toContain("secret detail");
    } finally {
      await queryRows("DROP TRIGGER fail_delete");
    }

    expect(await getIds("tag", "owner")).toContain("only");
    expect(await queryRows("SELECT tag_id FROM image_tag WHERE image_id = 'target'")).toHaveLength(3);

    const retried = await deleteImage("target");

    expect(retried.result).toMatchObject({ success: true });
    expect(await getIds("image", "owner")).toEqual(["sibling"]);
  });
});
