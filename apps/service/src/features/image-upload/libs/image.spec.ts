// @vitest-environment node
import { describe, expect, it } from "vitest";
import {
  createDisguisedHugeJpeg,
  createJpegWithGps,
  createPng,
  createPngHeader,
  createWebpWithExif,
  hasMetadata,
  RED,
  readPixel,
  TRANSPARENT,
} from "../../../../test/image";
import {
  generateAvatarImage,
  generateImageVariants,
  getImageDimensions,
  sanitizeImage,
  TooManyPixelsError,
} from "./image";

const isRed = ([r, , b]: number[]) => r > 150 && b < 100;
const isBlue = ([r, , b]: number[]) => b > 150 && r < 100;

/** 四隅のどこが赤いかを調べる */
async function findRedCorner(image: Uint8Array): Promise<string[]> {
  const corners = { 左上: [0.25, 0.25], 右上: [0.75, 0.25], 左下: [0.25, 0.75], 右下: [0.75, 0.75] };
  const reds: string[] = [];

  for (const [name, [x, y]] of Object.entries(corners)) {
    const pixel = await readPixel(image, x, y);
    expect(isRed(pixel) || isBlue(pixel)).toBe(true);
    if (isRed(pixel)) {
      reds.push(name);
    }
  }

  return reds;
}

describe("sanitizeImage", () => {
  // 回転を伴う場合、変換ライブラリが端に最大2pxの透明な余白を付けることがある
  it.each([
    [1, "左上", 64, 32],
    [2, "右上", 64, 32],
    [3, "右下", 64, 32],
    [4, "左下", 64, 32],
    [5, "左上", 32, 64],
    [6, "右上", 32, 64],
    [7, "右下", 32, 64],
    [8, "左下", 32, 64],
  ])("位置情報を除去し、向き(orientation=%i)は見た目と寸法に反映する", async (orientation, corner, width, height) => {
    const original = await createJpegWithGps(64, 32, orientation);
    expect(hasMetadata(original)).toBe(true);

    const sanitized = await sanitizeImage(original.buffer);

    expect(hasMetadata(sanitized.data)).toBe(false);
    expect(getImageDimensions(sanitized.data.buffer)).toEqual({ width: sanitized.width, height: sanitized.height });
    expect(Math.abs(sanitized.width - width)).toBeLessThanOrEqual(2);
    expect(Math.abs(sanitized.height - height)).toBeLessThanOrEqual(2);
    expect(await findRedCorner(sanitized.data)).toEqual([corner]);
  });

  it("回転で生じる透明な余白を、黒い線にしない", async () => {
    const sanitized = await sanitizeImage((await createJpegWithGps(400, 300, 6)).buffer);

    const edge = await readPixel(sanitized.data, 0, 0.5);

    expect(edge[3] === 0 || isBlue(edge) || isRed(edge)).toBe(true);
  });

  it("透過PNGはメタデータだけを除去し、色と透過を1ピクセルも変えない", async () => {
    const original = createPng(16, 16, (_, y) => (y < 8 ? RED : TRANSPARENT), { withMetadata: true });
    expect(hasMetadata(original)).toBe(true);

    const sanitized = await sanitizeImage(original.buffer);

    expect(hasMetadata(sanitized.data)).toBe(false);
    expect(sanitized.contentType).toBe("image/png");
    expect(await readPixel(sanitized.data, 0.5, 0.25)).toEqual(RED);
    expect((await readPixel(sanitized.data, 0.5, 0.75))[3]).toBe(0);
  });

  it.each([
    [true, "image/png"],
    [false, "image/jpeg"],
  ])("WebP（透過=%s）のメタデータを除去し、透過を保てる形式(%s)にする", async (isTransparent, contentType) => {
    const original = await createWebpWithExif(16, 16, { isTransparent });
    expect(hasMetadata(original)).toBe(true);

    const sanitized = await sanitizeImage(original.buffer);

    expect(hasMetadata(sanitized.data)).toBe(false);
    expect(sanitized.contentType).toBe(contentType);
    expect((await readPixel(sanitized.data, 0.5, 0.75))[3]).toBe(isTransparent ? 0 : 255);
  });

  it("最大辺長を超える画像は、縦横比を保って縮小した後の寸法を返す", async () => {
    const original = await createJpegWithGps(2400, 1200);

    const sanitized = await sanitizeImage(original.buffer);

    expect(sanitized).toMatchObject({ width: 2048, height: 1024 });
  });

  it("1200万画素の写真は受け付け、それを超える画像はデコードせずに拒否する", async () => {
    const photo = createPng(4032, 3024, () => RED);
    expect(await sanitizeImage(photo.buffer)).toMatchObject({ width: 2048, height: 1536 });

    await expect(sanitizeImage(createPngHeader(4097, 3072).buffer)).rejects.toThrow(TooManyPixelsError);
    await expect(sanitizeImage(createPngHeader(1, 4096 * 3072 + 1).buffer)).rejects.toThrow(TooManyPixelsError);
  });

  it("ヘッダーで実際より小さい寸法を名乗るWebPは、画素数制限をすり抜けさせず拒否する", async () => {
    const webp = await createWebpWithExif(64, 64, { isTransparent: false });
    webp.set([0, 0, 0, 0, 0, 0], 24); // VP8Xのキャンバスを1x1に書き換える
    expect(getImageDimensions(webp.buffer)).toEqual({ width: 1, height: 1 });

    await expect(sanitizeImage(webp.buffer)).rejects.toThrow();
  });

  it("寸法を読むライブラリをだまして小さく見せたJPEGも、デコードせずに拒否する", async () => {
    const jpeg = await createDisguisedHugeJpeg(20_000);
    expect(getImageDimensions(jpeg.buffer)).toEqual({ width: 8, height: 8 });

    await expect(sanitizeImage(jpeg.buffer)).rejects.toThrow(TooManyPixelsError);
  });

  it("画像として読めないデータは拒否する", async () => {
    await expect(sanitizeImage(new TextEncoder().encode("not an image").buffer)).rejects.toThrow();
  });
});

describe("generateAvatarImage", () => {
  it("アバター画像から位置情報を除去する", async () => {
    const original = await createJpegWithGps(64, 64);

    const avatar = await generateAvatarImage(original.buffer, { originalWidth: 64, originalHeight: 64 });

    expect(hasMetadata(avatar)).toBe(false);
    expect(await findRedCorner(avatar)).toEqual(["左上"]);
  });
});

describe("generateImageVariants", () => {
  it("メタデータ除去を挟んでも、公開画像は同じ寸法で、透過を保つ", async () => {
    const original = createPng(600, 300, (_, y) => (y < 150 ? RED : TRANSPARENT));
    const direct = await generateImageVariants(original.buffer);
    const sanitized = await generateImageVariants((await sanitizeImage(original.buffer)).data.buffer);

    for (const key of ["original", "thumbnail"] as const) {
      expect(getImageDimensions(sanitized[key])).toEqual(getImageDimensions(direct[key]));
      expect((await readPixel(new Uint8Array(sanitized[key]), 0.5, 0.9))[3]).toBe(0);
      expect(isRed(await readPixel(new Uint8Array(sanitized[key]), 0.5, 0.1))).toBe(true);
    }
  });
});
