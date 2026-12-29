import { afterEach, describe, expect, it, vi } from "vitest";
import { calcResizedDimensions, pickFallbackEncodeType, processImageFile, renameExtension } from "./process-image";

vi.mock("./thumbhash", () => ({ calculateThumbHashFromBitmap: () => "thumbhash" }));

describe("processImageFile", () => {
  /** 再エンコード後のファイルが、元のファイルより大きくなるブラウザを再現する */
  function stubEncoder(width: number, height: number) {
    vi.stubGlobal("createImageBitmap", async () => ({ width, height, close: () => {} }));
    vi.stubGlobal(
      "OffscreenCanvas",
      class {
        getContext = () => ({ drawImage: () => {} });
        convertToBlob = async () => new Blob([new Uint8Array(3 * 1024 * 1024)], { type: "image/webp" });
      },
    );
  }

  const original = new File([new Uint8Array(2 * 1024 * 1024)], "photo.png", { type: "image/png" });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("縮小が必要な画像は、ファイルが大きくなっても縮小後のものを送る（元の画素数ではサーバーに拒否されるため）", async () => {
    stubEncoder(8000, 6000);

    const { file, width, height } = await processImageFile(original);

    expect(file.type).toBe("image/webp");
    expect([width, height]).toEqual([2048, 1536]);
  });

  it("縮小が不要な画像は、再エンコードで大きくなったら元のファイルを送る", async () => {
    stubEncoder(2000, 1500);

    expect((await processImageFile(original)).file).toBe(original);
  });
});

describe("calcResizedDimensions", () => {
  it("最大辺長以下の画像はリサイズ不要と判定する", () => {
    expect(calcResizedDimensions(2048, 1024, 2048)).toEqual({
      width: 2048,
      height: 1024,
      needsResize: false,
    });
  });

  it("横長画像は幅を最大辺長に合わせて縮小する", () => {
    expect(calcResizedDimensions(4096, 2048, 2048)).toEqual({
      width: 2048,
      height: 1024,
      needsResize: true,
    });
  });

  it("縦長画像は高さを最大辺長に合わせて縮小する", () => {
    expect(calcResizedDimensions(1500, 3000, 2048)).toEqual({
      width: 1024,
      height: 2048,
      needsResize: true,
    });
  });

  it("縮小後の寸法は整数に丸められる", () => {
    const { width, height } = calcResizedDimensions(3001, 1999, 2048);

    expect(Number.isInteger(width)).toBe(true);
    expect(Number.isInteger(height)).toBe(true);
    // アスペクト比が概ね維持されていること
    expect(width / height).toBeCloseTo(3001 / 1999, 2);
  });

  it("正方形画像も正しく縮小する", () => {
    expect(calcResizedDimensions(4000, 4000, 2048)).toEqual({
      width: 2048,
      height: 2048,
      needsResize: true,
    });
  });
});

describe("pickFallbackEncodeType", () => {
  it("PNG原画は透過保持のためPNGを返す", () => {
    expect(pickFallbackEncodeType("image/png")).toBe("image/png");
  });

  it("JPEG原画はJPEGを返す", () => {
    expect(pickFallbackEncodeType("image/jpeg")).toBe("image/jpeg");
  });

  it("WebP原画はJPEGを返す", () => {
    expect(pickFallbackEncodeType("image/webp")).toBe("image/jpeg");
  });
});

describe("renameExtension", () => {
  it("拡張子をMIMEタイプに合わせて変更する", () => {
    expect(renameExtension("photo.jpg", "image/webp")).toBe("photo.webp");
  });

  it("拡張子がないファイル名にも拡張子を付与する", () => {
    expect(renameExtension("photo", "image/jpeg")).toBe("photo.jpeg");
  });

  it("ドットを複数含むファイル名は最後の拡張子のみ変更する", () => {
    expect(renameExtension("my.photo.png", "image/webp")).toBe("my.photo.webp");
  });
});
