// @vitest-environment node
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getAuth } from "@/features/auth/libs/auth";
import { deleteImageFn } from "@/features/image-delete/server-fn/delete-image";
import { deleteAccountFn } from "@/features/settings/server-fn/delete-account";
import type { UploadJobMessage } from "@/types/upload";
import { createLoggedInUser } from "../../../test/google-login";
import { createJpegWithGps, createPngHeader, hasMetadata } from "../../../test/image";
import { queryRows, setupPlatform, withBrokenBucket } from "../../../test/platform";
import { runInRequest } from "../../../test/server-fn";
import { UPLOAD_ERROR_MESSAGE } from "./constants/error";
import { handleUploadQueue } from "./queue/handler";
import { uploadFn } from "./server-fn/upload";
import { uploadTempFn } from "./server-fn/upload-temp";

vi.mock("@tanstack/react-start", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  createServerFn: (await import("../../../test/server-fn")).createServerFn,
}));

const { sendQueue } = setupPlatform();

const THUMBHASH = "3OcRJYB4d3h/iIeHeEh3eIhw+j3A";

async function readObjects(bucket: R2Bucket) {
  const { objects } = await bucket.list();
  return Promise.all(
    objects.map(async ({ key }) => {
      const object = await bucket.get(key);
      return {
        key,
        data: new Uint8Array((await object?.arrayBuffer()) ?? []),
        contentType: object?.httpMetadata?.contentType,
        customMetadata: object?.customMetadata,
      };
    }),
  );
}

async function runQueue(body: UploadJobMessage) {
  const message = { body, attempts: 1, ack: vi.fn(), retry: vi.fn() };
  await handleUploadQueue({ messages: [message] } as unknown as MessageBatch<UploadJobMessage>);
  return message;
}

/** OpenAIへの送信を差し替え、送られた画像を記録する */
function stubModeration(onRequest?: () => Promise<unknown>) {
  const sentImages: Uint8Array[] = [];
  const originalFetch = globalThis.fetch;

  vi.stubGlobal("fetch", async (...args: Parameters<typeof fetch>) => {
    if (String(args[0]) !== "https://api.openai.com/v1/moderations") {
      return originalFetch(...args);
    }

    const { input } = JSON.parse(String(args[1]?.body));
    sentImages.push(new Uint8Array(Buffer.from(input[0].image_url.url.split(",")[1], "base64")));
    await onRequest?.();

    return Response.json({ results: [{ flagged: false }] });
  });

  return sentImages;
}

async function uploadTemp(cookie: string, image: Uint8Array<ArrayBuffer>): Promise<string> {
  const formData = new FormData();
  formData.append("file", new File([image], "photo.jpg", { type: "image/jpeg" }));

  const { result } = await runInRequest(cookie, () => uploadTempFn({ data: formData }));
  if (!result?.success) {
    throw new Error("アップロードに失敗しました");
  }

  return result.tempImageId;
}

async function publish(cookie: string, tempImageId: string) {
  const { result } = await runInRequest(cookie, () =>
    uploadFn({ data: { tempImageId, title: "タイトル", tags: ["タグ"], thumbhash: THUMBHASH } }),
  );
  expect(result).toMatchObject({ success: true });
}

describe("画像の投稿", () => {
  beforeEach(() => {
    sendQueue.mockClear();
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    for (const bucket of [env.TEMP_R2_BUCKET, env.IMAGES_R2_BUCKET]) {
      const { objects } = await bucket.list();
      await Promise.all(objects.map(({ key }) => bucket.delete(key)));
    }
  });

  it("位置情報付きの写真を投稿しても、一時保存・違反判定への送信・公開画像のどこにも残らない", async () => {
    const cookie = await createLoggedInUser(getAuth(), "gps");
    const original = await createJpegWithGps(64, 32);
    const sentImages = stubModeration();

    const tempImageId = await uploadTemp(cookie, original);

    // (a) 一時バケット。寸法は後続の検証用に残る
    const [temp, ...others] = await readObjects(env.TEMP_R2_BUCKET);
    expect(others).toEqual([]);
    expect(temp).toMatchObject({
      key: tempImageId,
      contentType: "image/jpeg",
      customMetadata: { userId: "gps", width: "64", height: "32" },
    });
    expect(hasMetadata(temp.data)).toBe(false);

    // (b) OpenAIへの送信
    expect(sendQueue).toHaveBeenCalledWith({ type: "moderate", tempImageId, userId: "gps" });
    await runQueue({ type: "moderate", tempImageId, userId: "gps" });
    expect(sentImages).toHaveLength(1);
    expect(hasMetadata(sentImages[0])).toBe(false);

    // (c) 公開画像
    await publish(cookie, tempImageId);
    const message = await runQueue({ type: "publish", imageId: tempImageId, userId: "gps" });
    expect(message.ack).toHaveBeenCalledOnce();

    const published = await readObjects(env.IMAGES_R2_BUCKET);
    expect(published.map(({ key }) => key)).toEqual([
      `images/gps/${tempImageId}.webp`,
      `images/gps/${tempImageId}_thumbnail.webp`,
    ]);
    expect(published.some(({ data }) => hasMetadata(data))).toBe(false);
    expect(await queryRows("SELECT status, width, height FROM image WHERE id = ?", tempImageId)).toEqual([
      { status: "published", width: 64, height: 32 },
    ]);
    expect(await readObjects(env.TEMP_R2_BUCKET)).toEqual([]);
  });

  it("投稿処理を待つ間に画像を削除したら、OpenAIへ送らず、公開もしない", async () => {
    const cookie = await createLoggedInUser(getAuth(), "deleted-before");
    const sentImages = stubModeration();
    const imageId = await uploadTemp(cookie, await createJpegWithGps(64, 32));
    await publish(cookie, imageId);

    await runInRequest(cookie, () => deleteImageFn({ data: { imageId } }));
    const message = await runQueue({ type: "publish", imageId, userId: "deleted-before" });

    expect(message.ack).toHaveBeenCalledOnce();
    expect(sentImages).toEqual([]);
    expect(await readObjects(env.IMAGES_R2_BUCKET)).toEqual([]);
    expect(await readObjects(env.TEMP_R2_BUCKET)).toEqual([]);
  });

  it("投稿前に退会したら、残った違反判定のジョブはOpenAIへ送らずに一時画像を消す", async () => {
    const cookie = await createLoggedInUser(getAuth(), "left");
    const tempImageId = await uploadTemp(cookie, await createJpegWithGps(64, 32));
    const sentImages = stubModeration();
    const formData = new FormData();
    formData.append("confirmation", "またね");
    await runInRequest(cookie, () => deleteAccountFn({ data: formData }));

    const message = await runQueue({ type: "moderate", tempImageId, userId: "left" });

    expect(message.ack).toHaveBeenCalledOnce();
    expect(sentImages).toEqual([]);
    expect(await readObjects(env.TEMP_R2_BUCKET)).toEqual([]);
  });

  it("画像を削除したら、残った違反判定のジョブはOpenAIへ送らない", async () => {
    const cookie = await createLoggedInUser(getAuth(), "removed");
    const imageId = await uploadTemp(cookie, await createJpegWithGps(64, 32));
    await publish(cookie, imageId);
    const sentImages = stubModeration();
    await runInRequest(cookie, () => deleteImageFn({ data: { imageId } }));

    const message = await runQueue({ type: "moderate", tempImageId: imageId, userId: "removed" });

    expect(message.ack).toHaveBeenCalledOnce();
    expect(sentImages).toEqual([]);
    expect(await readObjects(env.TEMP_R2_BUCKET)).toEqual([]);
  });

  it("退会したかを確認できないときは、OpenAIへ送らずにリトライする", async () => {
    const cookie = await createLoggedInUser(getAuth(), "unsure");
    const tempImageId = await uploadTemp(cookie, await createJpegWithGps(64, 32));
    const sentImages = stubModeration();
    await queryRows("ALTER TABLE user RENAME TO user_broken");

    try {
      const message = await runQueue({ type: "moderate", tempImageId, userId: "unsure" });

      expect(message.retry).toHaveBeenCalledOnce();
      expect(message.ack).not.toHaveBeenCalled();
      expect(sentImages).toEqual([]);
    } finally {
      await queryRows("ALTER TABLE user_broken RENAME TO user");
    }

    await runQueue({ type: "moderate", tempImageId, userId: "unsure" });
    expect(sentImages).toHaveLength(1);
  });

  it("公開した直後の回収に失敗しても、リトライで公開画像を消す", async () => {
    const cookie = await createLoggedInUser(getAuth(), "cleanup-retry");
    const imageId = await uploadTemp(cookie, await createJpegWithGps(64, 32));
    await publish(cookie, imageId);
    const job: UploadJobMessage = { type: "publish", imageId, userId: "cleanup-retry" };
    stubModeration(() => queryRows("DELETE FROM image WHERE id = ?", imageId));

    const failed = await withBrokenBucket("delete", () => runQueue(job));

    expect(failed.retry).toHaveBeenCalledOnce();
    expect(await readObjects(env.IMAGES_R2_BUCKET)).toHaveLength(2);

    const retried = await runQueue(job);

    expect(retried.ack).toHaveBeenCalledOnce();
    expect(await readObjects(env.IMAGES_R2_BUCKET)).toEqual([]);
    expect(await readObjects(env.TEMP_R2_BUCKET)).toEqual([]);
  });

  it("展開すると巨大になる画像は、保存も違反判定への送信もせずに理由を返す", async () => {
    const cookie = await createLoggedInUser(getAuth(), "bomb");
    const formData = new FormData();
    formData.append("file", new File([createPngHeader(20_000, 20_000)], "bomb.png", { type: "image/png" }));

    const { result } = await runInRequest(cookie, () => uploadTempFn({ data: formData }));

    expect(result).toEqual({ success: false, error: UPLOAD_ERROR_MESSAGE.IMAGE_TOO_MANY_PIXELS });
    expect(await readObjects(env.TEMP_R2_BUCKET)).toEqual([]);
    expect(sendQueue).not.toHaveBeenCalled();
  });

  it("投稿処理の途中で退会したら、後から置かれた画像も残さない", async () => {
    const cookie = await createLoggedInUser(getAuth(), "deleted-during");
    const imageId = await uploadTemp(cookie, await createJpegWithGps(64, 32));
    await publish(cookie, imageId);

    const formData = new FormData();
    formData.append("confirmation", "またね");
    stubModeration(() => runInRequest(cookie, () => deleteAccountFn({ data: formData })));

    const message = await runQueue({ type: "publish", imageId, userId: "deleted-during" });

    expect(message.ack).toHaveBeenCalledOnce();
    expect(await queryRows("SELECT id FROM user WHERE id = 'deleted-during'")).toEqual([]);
    expect(await readObjects(env.IMAGES_R2_BUCKET)).toEqual([]);
    expect(await readObjects(env.TEMP_R2_BUCKET)).toEqual([]);
  });
});
