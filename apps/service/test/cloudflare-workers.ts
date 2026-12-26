/**
 * テスト用の `cloudflare:workers`
 *
 * envの中身は test/platform.ts の setupPlatform() で差し込む
 */
export const env = {} as Cloudflare.Env;

const pending: Promise<unknown>[] = [];

export function waitUntil(promise: Promise<unknown>): void {
  pending.push(promise);
}
