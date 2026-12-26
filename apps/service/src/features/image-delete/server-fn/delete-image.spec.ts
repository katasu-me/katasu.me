// @vitest-environment node
import { env } from "cloudflare:workers";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getAuth } from "@/features/auth/libs/auth";
import { createLoggedInUser } from "../../../../test/google-login";
import { queryRows, setupPlatform } from "../../../../test/platform";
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
    expect(await env.IMAGES_R2_BUCKET.head("images/owner/target.webp")).toBeNull();
    expect(await env.IMAGES_R2_BUCKET.head("images/owner/target_thumbnail.webp")).toBeNull();
    expect(await env.IMAGES_R2_BUCKET.head("images/owner/sibling.webp")).not.toBeNull();
  });

  it("他人の画像を指定しても、画像もタグも削除されない", async () => {
    const { result } = await deleteImage("other-image");

    expect(result).toMatchObject({ success: false });
    expect(await getIds("image", "other")).toEqual(["other-image"]);
    expect(await getIds("tag", "other")).toEqual(["other-tag"]);
    expect(await env.IMAGES_R2_BUCKET.head("images/other/other-image.webp")).not.toBeNull();
  });

  it("画像の削除に失敗したら、タグだけが消えた状態にしない", async () => {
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
  });
});
