import { crc32, deflateSync } from "node:zlib";
import { optimizeImageExt } from "wasm-image-optimization";

/** フィクスチャのメタデータに埋め込む目印 */
export const METADATA_MARKER = "SECRET-LOCATION-MARKER";

type Rgba = [number, number, number, number];

const concat = (...parts: (Uint8Array | string)[]) =>
  new Uint8Array(Buffer.concat(parts.map((part) => (typeof part === "string" ? Buffer.from(part, "latin1") : part))));

const uint = (value: number, bytes: 2 | 4, isLittleEndian = false) => {
  const buffer = Buffer.alloc(bytes);
  if (isLittleEndian) {
    buffer.writeUIntLE(value, 0, bytes);
  } else {
    buffer.writeUIntBE(value, 0, bytes);
  }
  return new Uint8Array(buffer);
};

/** GPSの緯度経度・説明文・向きを含むEXIF（TIFF形式） */
function createExif(orientation: number): Uint8Array {
  const entry = (tag: number, type: number, count: number, value: Uint8Array) =>
    concat(uint(tag, 2), uint(type, 2), uint(count, 4), concat(value, new Uint8Array(4)).slice(0, 4));

  const description = concat(METADATA_MARKER, "\0");
  const ifd0Offset = 8;
  const descriptionOffset = ifd0Offset + 2 + 12 * 3 + 4;
  const gpsOffset = descriptionOffset + description.length;
  const latitudeOffset = gpsOffset + 2 + 12 * 4 + 4;
  const rationals = (...values: number[]) => concat(...values.flatMap((value) => [uint(value, 4), uint(1, 4)]));

  return concat(
    "MM\0*",
    uint(ifd0Offset, 4),
    uint(3, 2),
    entry(0x010e, 2, description.length, uint(descriptionOffset, 4)),
    entry(0x0112, 3, 1, uint(orientation, 2)),
    entry(0x8825, 4, 1, uint(gpsOffset, 4)),
    uint(0, 4),
    description,
    uint(4, 2),
    entry(0x0001, 2, 2, concat("N\0")),
    entry(0x0002, 5, 3, uint(latitudeOffset, 4)),
    entry(0x0003, 2, 2, concat("E\0")),
    entry(0x0004, 5, 3, uint(latitudeOffset + 24, 4)),
    uint(0, 4),
    rationals(35, 41, 22),
    rationals(139, 41, 30),
  );
}

const pngChunk = (type: string, data: Uint8Array) => {
  const body = concat(type, data);
  return concat(uint(data.length, 4), body, uint(crc32(body), 4));
};

/** 1ピクセルずつ色を指定してPNGを作る */
export function createPng(
  width: number,
  height: number,
  getPixel: (x: number, y: number) => Rgba,
  options: { withMetadata?: boolean } = {},
): Uint8Array<ArrayBuffer> {
  const rows = Array.from({ length: height }, (_, y) =>
    Uint8Array.from([0, ...Array.from({ length: width }, (_, x) => getPixel(x, y)).flat()]),
  );

  return concat(
    "\x89PNG\r\n\x1a\n",
    pngChunk("IHDR", concat(uint(width, 4), uint(height, 4), Uint8Array.from([8, 6, 0, 0, 0]))),
    ...(options.withMetadata
      ? [pngChunk("eXIf", createExif(1)), pngChunk("tEXt", concat("Comment\0", METADATA_MARKER))]
      : []),
    pngChunk("IDAT", deflateSync(concat(...rows))),
    pngChunk("IEND", new Uint8Array()),
  );
}

/**
 * 実際の寸法を巨大に書き換えたうえで、寸法を読むライブラリには8x8に見えるよう細工したJPEG
 *
 * フレームを算術符号化（SOF9）と名乗らせ、画像データの先頭に偽のフレーム（SOF0）を置く
 */
export async function createDisguisedHugeJpeg(size: number): Promise<Uint8Array<ArrayBuffer>> {
  const jpeg = await createJpegWithGps(64, 32);
  const view = new DataView(jpeg.buffer);
  const findSegment = (marker: number) => {
    let offset = 2;
    while (jpeg[offset + 1] !== marker) {
      offset += 2 + view.getUint16(offset + 2);
    }
    return offset;
  };

  const frameOffset = findSegment(0xc0);
  jpeg[frameOffset + 1] = 0xc9;
  view.setUint16(frameOffset + 5, size);
  view.setUint16(frameOffset + 7, size);

  const scanOffset = findSegment(0xda);
  const dataOffset = scanOffset + 2 + view.getUint16(scanOffset + 2);
  const fakeFrame = Uint8Array.from([0xff, 0xc0, 0, 17, 8, 0, 8, 0, 8, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0]);

  return concat(jpeg.subarray(0, dataOffset), fakeFrame, jpeg.subarray(dataOffset));
}

/** 寸法だけを名乗るPNG（画素データは空） */
export function createPngHeader(width: number, height: number): Uint8Array<ArrayBuffer> {
  return concat(
    "\x89PNG\r\n\x1a\n",
    pngChunk("IHDR", concat(uint(width, 4), uint(height, 4), Uint8Array.from([8, 6, 0, 0, 0]))),
    pngChunk("IDAT", deflateSync(new Uint8Array())),
    pngChunk("IEND", new Uint8Array()),
  );
}

export const RED: Rgba = [220, 20, 20, 255];
export const BLUE: Rgba = [20, 20, 220, 255];
export const TRANSPARENT: Rgba = [0, 0, 0, 0];

/** 左上の4分の1だけ赤く、残りが青い画像（向きが変わると赤の位置が動く） */
const getCornerPixel = (width: number, height: number) => (x: number, y: number) =>
  x < width / 2 && y < height / 2 ? RED : BLUE;

async function encode(image: Uint8Array, format: "jpeg" | "webp"): Promise<Uint8Array> {
  const result = await optimizeImageExt({ image: Buffer.from(image), format, quality: 95 });
  if (!result) {
    throw new Error("フィクスチャの作成に失敗しました");
  }
  return result.data;
}

/** GPS・XMP・コメントを含むJPEG */
export async function createJpegWithGps(
  width: number,
  height: number,
  orientation = 1,
): Promise<Uint8Array<ArrayBuffer>> {
  const jpeg = await encode(createPng(width, height, getCornerPixel(width, height)), "jpeg");
  const segment = (marker: number, data: Uint8Array) =>
    concat(Uint8Array.from([0xff, marker]), uint(data.length + 2, 2), data);

  return concat(
    jpeg.subarray(0, 2),
    segment(0xe1, concat("Exif\0\0", createExif(orientation))),
    segment(0xe1, concat("http://ns.adobe.com/xap/1.0/\0", `<x:xmpmeta>${METADATA_MARKER}</x:xmpmeta>`)),
    segment(0xfe, concat(METADATA_MARKER)),
    jpeg.subarray(2),
  );
}

/** EXIFを含むWebP。透過の有無を選べる */
export async function createWebpWithExif(
  width: number,
  height: number,
  options: { isTransparent: boolean },
): Promise<Uint8Array<ArrayBuffer>> {
  const getPixel = (_: number, y: number) => (options.isTransparent && y >= height / 2 ? TRANSPARENT : RED);
  const webp = await encode(createPng(width, height, getPixel), "webp");
  const exif = createExif(1);
  const exifChunk = concat("EXIF", uint(exif.length, 4, true), exif, new Uint8Array(exif.length % 2));
  const chunkType = Buffer.from(webp.subarray(12, 16)).toString("latin1");

  let chunks: Uint8Array;

  if (chunkType === "VP8X") {
    chunks = webp.slice(12);
    chunks[8] |= 0x08; // EXIFありのフラグ
  } else {
    const size = concat(uint(width - 1, 4, true).slice(0, 3), uint(height - 1, 4, true).slice(0, 3));
    chunks = concat("VP8X", uint(10, 4, true), Uint8Array.from([0x08, 0, 0, 0]), size, webp.subarray(12));
  }

  return concat("RIFF", uint(4 + chunks.length + exifChunk.length, 4, true), "WEBP", chunks, exifChunk);
}

/** 指定した位置（0〜1の割合）の色を取り出す */
export async function readPixel(image: Uint8Array, ratioX: number, ratioY: number): Promise<Rgba> {
  const decoded = await optimizeImageExt({ image: Buffer.from(image), format: "raw" });
  if (!decoded) {
    throw new Error("画像を読み込めませんでした");
  }

  const x = Math.floor(decoded.width * ratioX);
  const y = Math.floor(decoded.height * ratioY);
  const offset = (y * decoded.width + x) * 4;

  return [...decoded.data.subarray(offset, offset + 4)] as Rgba;
}

/** 画像のバイト列に、EXIFなどのメタデータや目印が残っているか */
export function hasMetadata(image: Uint8Array): boolean {
  const text = Buffer.from(image).toString("latin1");
  return ["Exif\0\0", "EXIF", "eXIf", "http://ns.adobe.com/xap/", "MM\0*", METADATA_MARKER].some((marker) =>
    text.includes(marker),
  );
}
