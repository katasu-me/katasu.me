import { imageSize } from "image-size";
import { type OptimizeParams, optimizeImageExt } from "wasm-image-optimization";
import type { ImageDimensions } from "@/types/image";
import { IMAGE_MAX_SIZE, MAX_DECODE_PIXELS } from "../constants/image";

/** WebP変換時のデフォルト画質 */
const DEFAULT_QUALITY = 80;

/** アバター画像のサイズ */
const AVATAR_SIZE = 400;

/** サムネイルの最大サイズ */
const THUMBNAIL_MAX_SIZE = 500;

/**
 * メタデータ除去時のJPEG画質
 *
 * 公開時にもう一度WebP（q80）へ変換されるため、二重の劣化が見えない画質にする。
 * 2048pxの写真では、WebP q80へ直接変換した場合との差が0.1dB以下だった（WebP q90を挟むと0.7〜0.8dB悪化）
 */
const SANITIZE_JPEG_QUALITY = 95;

/** 回転を伴うEXIF orientationの値（反転だけの2と4は含まない） */
const ROTATED_ORIENTATIONS = [3, 5, 6, 7, 8];

/** 許容される最大アスペクト比（縦:横 または 横:縦） */
export const MAX_ASPECT_RATIO = 4;

/** 投稿画像のバリアント（オリジナル + サムネイル） */
export type ImageVariants = {
  original: ArrayBuffer;
  thumbnail: ArrayBuffer;
};

/** メタデータを除去した画像 */
export type SanitizedImage = {
  data: Uint8Array<ArrayBuffer>;
  contentType: "image/jpeg" | "image/png";
} & ImageDimensions;

/** 画素数が多すぎて、安全にデコードできない画像 */
export class TooManyPixelsError extends Error {
  override name = "TooManyPixelsError";
}

type GenerateImageOptions = {
  originalWidth: number;
  originalHeight: number;
};

type ConvertWebpOptions = {
  maxWidth?: number;
  maxHeight?: number;
} & GenerateImageOptions &
  Pick<OptimizeParams, "quality">;

/**
 * WebP形式へ変換する共通処理
 *
 * アスペクト比チェックやエラーラッピングは呼び出し側が責務を持つ
 */
async function convertToWebpInternal(imageData: ArrayBuffer, options: ConvertWebpOptions): Promise<Uint8Array> {
  const width = options.maxWidth ? Math.min(options.originalWidth, options.maxWidth) : options.originalWidth;
  const height = options.maxHeight ? Math.min(options.originalHeight, options.maxHeight) : options.originalHeight;

  const result = await optimizeImageExt({
    format: "webp",
    image: imageData,
    width,
    height,
    quality: options.quality ?? DEFAULT_QUALITY,
  });

  if (!result) {
    throw new Error("画像の最適化に失敗しました");
  }

  return result.data;
}

/**
 * WebP形式へ変換（アバター画像用）
 *
 * アスペクト比チェックを含む
 */
async function convertToWebp(imageData: ArrayBuffer, options: ConvertWebpOptions): Promise<Uint8Array> {
  const aspectRatio =
    Math.max(options.originalWidth, options.originalHeight) / Math.min(options.originalWidth, options.originalHeight);

  if (aspectRatio > MAX_ASPECT_RATIO) {
    throw new Error(`画像のアスペクト比が極端すぎます（最大${MAX_ASPECT_RATIO}:1まで）`);
  }

  try {
    return await convertToWebpInternal(imageData, options);
  } catch (error) {
    throw new Error(`画像のリサイズに失敗しました: ${error}`);
  }
}

/**
 * 投稿画像をWebP形式へ変換
 */
async function convertImageToWebp(imageData: ArrayBuffer, options: ConvertWebpOptions): Promise<ArrayBuffer> {
  const data = await convertToWebpInternal(imageData, options);
  return data.buffer as ArrayBuffer;
}

/**
 * 画像サイズと向きを取得
 * @param imageData 画像データ
 * @returns 画像サイズ情報（orientation考慮済み）
 */
export function getImageDimensions(imageData: ArrayBuffer): ImageDimensions {
  const dimensions = imageSize(new Uint8Array(imageData));

  if (!dimensions.width || !dimensions.height) {
    throw new Error("画像サイズの取得に失敗しました");
  }

  // orientationの値が 5, 6, 7, 8 (90度または270度回転) の場合は入れ替える
  // @see https://exiftool.org/TagNames/EXIF.html#:~:text=0x0112,8%20=%20Rotate%20270%20CW
  const needsSwap = dimensions.orientation && [5, 6, 7, 8].includes(dimensions.orientation);
  const width = needsSwap ? dimensions.height : dimensions.width;
  const height = needsSwap ? dimensions.width : dimensions.height;

  return { width, height };
}

/**
 * JPEGのデコーダーが実際に読む寸法を取得する
 *
 * image-sizeは算術符号化などのフレーム（SOF3以降）を読み飛ばし、後ろに置かれた偽の寸法を返すことがある。
 * 確保されるメモリを正しく見積もるため、libjpegと同じ規則でマーカーをたどり、最初のフレームの寸法を読む
 * @see https://www.w3.org/Graphics/JPEG/itu-t81.pdf (B.1.1)
 */
function getJpegFrameDimensions(bytes: Uint8Array): ImageDimensions {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2; // 先頭のSOI

  while (offset < bytes.length) {
    // マーカーは「0xFF（連続可）+ 0x00以外」。それ以外のバイトは読み飛ばされる
    if (bytes[offset] !== 0xff || bytes[offset + 1] === 0x00 || bytes[offset + 1] === 0xff) {
      offset++;
      continue;
    }

    const marker = bytes[offset + 1];
    offset += 2;

    // SOF0〜SOF15（DHT・JPG・DACを除く）
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return { width: view.getUint16(offset + 5), height: view.getUint16(offset + 3) };
    }

    // フレームより先に画像データや終端が来るものは壊れている
    if ([0xd8, 0xd9, 0xda].includes(marker)) {
      break;
    }

    // TEMとRSTは長さを持たない
    const hasLength = marker !== 0x01 && !(marker >= 0xd0 && marker <= 0xd7);
    offset += hasLength ? view.getUint16(offset) : 0;
  }

  throw new Error("JPEGのフレームが見つかりません");
}

/**
 * デコードしてもメモリを使い切らない画素数かを、ヘッダーだけを読んで確認する
 *
 * 小さなファイルでも展開後に巨大になる画像があるため、デコードの前に呼ぶ
 */
function assertDecodable(bytes: Uint8Array): void {
  const { type, ...dimensions } = imageSize(bytes);
  const { width, height } = type === "jpg" ? getJpegFrameDimensions(bytes) : dimensions;

  if (width * height > MAX_DECODE_PIXELS) {
    throw new TooManyPixelsError(`画素数が多すぎます: ${width}x${height}`);
  }
}

/**
 * WebPが透過情報を持つかどうかをヘッダーから判定する
 * @see https://developers.google.com/speed/webp/docs/riff_container
 */
function hasWebpAlpha(bytes: Uint8Array): boolean {
  const chunkType = String.fromCharCode(...bytes.subarray(12, 16));

  switch (chunkType) {
    case "VP8X":
      return (bytes[20] & 0x10) !== 0;
    case "VP8L":
      return (bytes[24] & 0x10) !== 0;
    default:
      return false;
  }
}

/**
 * 再エンコード先の形式を、実際のバイト列から決める
 *
 * 透過を持ちうる画像は可逆のPNG、それ以外は軽いJPEGにする。
 * 回転を伴うJPEGは、変換ライブラリが端に最大2pxの透明な余白を付けることがあり、
 * JPEGにすると黒い線になるためPNGにする
 */
function pickSanitizedFormat(bytes: Uint8Array): "jpeg" | "png" {
  const { type, orientation = 1 } = imageSize(bytes);

  switch (type) {
    case "jpg":
      return ROTATED_ORIENTATIONS.includes(orientation) ? "png" : "jpeg";
    case "png":
      return "png";
    case "webp":
      return hasWebpAlpha(bytes) ? "png" : "jpeg";
    default:
      throw new Error("未対応の画像形式です");
  }
}

/**
 * 画像を再エンコードして、EXIF・位置情報などのメタデータを取り除く
 *
 * ピクセルだけを取り出して作り直すため、未知のメタデータも残らない。
 * 向き（EXIF orientation）は除去前に画像へ反映される
 *
 * @param imageData 画像データ
 * @returns メタデータを除去した画像（最大辺長はIMAGE_MAX_SIZE以下）
 * @throws {TooManyPixelsError} 画素数がMAX_DECODE_PIXELSを超える場合
 */
export async function sanitizeImage(imageData: ArrayBuffer): Promise<SanitizedImage> {
  const bytes = new Uint8Array(imageData);
  const format = pickSanitizedFormat(bytes);
  // 変換ライブラリは回転前の向きで寸法を解釈するため、getImageDimensions() の入れ替え後の値は使わない
  const { width, height } = imageSize(bytes);

  assertDecodable(bytes);

  const result = await optimizeImageExt({
    format,
    image: imageData,
    width: Math.min(width, IMAGE_MAX_SIZE),
    height: Math.min(height, IMAGE_MAX_SIZE),
    quality: SANITIZE_JPEG_QUALITY,
  });

  if (!result) {
    throw new Error("画像の変換に失敗しました");
  }

  // Uint8Array.from() で作られた専用のバッファなので、余分なバイトは含まない
  const data = result.data as Uint8Array<ArrayBuffer>;

  return { data, contentType: `image/${format}`, ...getImageDimensions(data.buffer) };
}

/**
 * アバター画像を生成
 * @param imageData 画像
 * @returns アバター画像
 */
export async function generateAvatarImage(imageData: ArrayBuffer, opts: GenerateImageOptions): Promise<Uint8Array> {
  try {
    return await convertToWebp(imageData, {
      ...opts,
      maxWidth: AVATAR_SIZE,
      maxHeight: AVATAR_SIZE,
      quality: 50,
    });
  } catch (error) {
    throw new Error(`アバター画像の生成に失敗しました: ${error}`);
  }
}

/**
 * 投稿画像のバリアント（オリジナル + サムネイル）を生成
 * @param imageData 画像データ
 * @returns オリジナルとサムネイルのバリアント
 */
export async function generateImageVariants(imageData: ArrayBuffer): Promise<ImageVariants> {
  const { width, height } = getImageDimensions(imageData);

  const [original, thumbnail] = await Promise.all([
    convertImageToWebp(imageData, {
      originalWidth: width,
      originalHeight: height,
      maxWidth: IMAGE_MAX_SIZE,
      maxHeight: IMAGE_MAX_SIZE,
    }),
    convertImageToWebp(imageData, {
      originalWidth: width,
      originalHeight: height,
      maxWidth: THUMBNAIL_MAX_SIZE,
      maxHeight: THUMBNAIL_MAX_SIZE,
      quality: 50,
    }),
  ]);

  return { original, thumbnail };
}
