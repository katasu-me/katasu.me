/** 投稿画像の最大サイズ (2K)。クライアント（process-image）とサーバー（queue handler）の双方で参照する */
export const IMAGE_MAX_SIZE = 2048;

/**
 * サーバーでデコードする画像の最大画素数（1200万画素の写真が収まる値）
 *
 * デコードには1画素あたり約8バイト使い、この値で約105MBになる（Workersのメモリ上限は128MB）。
 * 画面からの投稿はIMAGE_MAX_SIZEまで縮小済みのため、この制限にはかからない
 */
export const MAX_DECODE_PIXELS = 4096 * 3072;
