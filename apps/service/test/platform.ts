import { env } from "cloudflare:workers";
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, vi } from "vitest";
import { getPlatformProxy } from "wrangler";
import type { UploadJobMessage } from "@/types/upload";

const SERVICE_DIR = path.resolve(import.meta.dirname, "..");
const MIGRATIONS_DIR = path.resolve(SERVICE_DIR, "../../packages/service-db/src/migrations");

/** D1のexecは1行を1文として扱うため、マイグレーションを1文1行にまとめる */
function readMigrations(): string {
  return fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((file) => file.endsWith(".sql"))
    .sort()
    .flatMap((file) => fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8").split(";"))
    .map((sql) => sql.replaceAll("--> statement-breakpoint", "").replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .map((sql) => `${sql};`)
    .join("\n");
}

/**
 * ローカルのworkerdで動く本物のD1・R2・KVを用意し、`cloudflare:workers` のenvへ差し込む
 *
 * データはメモリ上だけに置かれ、テストファイルごとに独立する。Queueは送信内容を確認するためモックにする
 */
export function setupPlatform() {
  const sendQueue = vi.fn<(message: UploadJobMessage) => Promise<void>>().mockResolvedValue(undefined);
  let dispose: (() => Promise<void>) | undefined;

  beforeAll(async () => {
    const platform = await getPlatformProxy<Cloudflare.Env>({
      configPath: path.join(SERVICE_DIR, "wrangler.develop.toml"),
      persist: false,
    });

    dispose = platform.dispose;

    Object.assign(env, platform.env, {
      BETTER_AUTH_URL: "http://localhost:3000",
      BETTER_AUTH_SECRET: "test-secret-test-secret-test-secret",
      GOOGLE_CLIENT_ID: "google-client-id",
      GOOGLE_CLIENT_SECRET: "google-client-secret",
      OPENAI_API_KEY: "openai-api-key",
      UPLOAD_QUEUE: { send: sendQueue },
    });

    await env.DB.exec(readMigrations());
    await env.DB.exec("INSERT INTO plan (id, name, maxPhotos) VALUES ('free', 'free', 1000);");
  }, 60_000);

  afterAll(async () => {
    await dispose?.();
  });

  return { sendQueue };
}

export async function queryRows<T = Record<string, unknown>>(sql: string, ...params: unknown[]): Promise<T[]> {
  const { results } = await env.DB.prepare(sql)
    .bind(...params)
    .all<T>();
  return results;
}

/** 同意まで済んでいる登録済みユーザーを作る */
export async function createUser(id: string, overrides: { name?: string } = {}): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO user (id, name, email, emailVerified, termsAgreedAt, privacyPolicyAgreedAt) VALUES (?, ?, ?, 1, 1, 1)",
  )
    .bind(id, overrides.name ?? `name-${id}`, `${id}@example.com`)
    .run();
}

/** envの一部を差し替えて処理を実行する */
export async function withEnv<T>(overrides: Partial<Cloudflare.Env>, callback: () => Promise<T>): Promise<T> {
  const originals = Object.fromEntries(Object.keys(overrides).map((key) => [key, Reflect.get(env, key)]));

  Object.assign(env, overrides);

  try {
    return await callback();
  } finally {
    Object.assign(env, originals);
  }
}

/** 指定した操作だけを差し替えたR2やKVを作る */
export function overrideMethod<T extends object, K extends keyof T>(target: T, method: K, override: T[K]): T {
  return new Proxy(target, {
    get: (original, key) => (key === method ? override : Reflect.get(original, key)),
  });
}

const fail = async () => {
  throw new Error("Storage is unavailable");
};

/** 指定した操作だけが失敗する公開バケットに差し替えて処理を実行する */
export function withBrokenBucket<T>(method: "delete" | "list", callback: () => Promise<T>): Promise<T> {
  return withEnv({ IMAGES_R2_BUCKET: overrideMethod(env.IMAGES_R2_BUCKET, method, fail) }, callback);
}

/** 指定した操作だけが失敗する一時バケットに差し替えて処理を実行する */
export function withBrokenTempBucket<T>(method: "delete", callback: () => Promise<T>): Promise<T> {
  return withEnv({ TEMP_R2_BUCKET: overrideMethod(env.TEMP_R2_BUCKET, method, fail) }, callback);
}

/** 指定した操作だけが失敗するKVに差し替えて処理を実行する */
export function withBrokenKV<T>(method: "put" | "delete", callback: () => Promise<T>): Promise<T> {
  return withEnv({ CACHE_KV: overrideMethod(env.CACHE_KV, method, fail) }, callback);
}

/** 指定したテーブルの行を削除できない状態にして処理を実行する */
export async function withUndeletableTable<T>(table: "user" | "image", callback: () => Promise<T>): Promise<T> {
  await queryRows(
    `CREATE TRIGGER fail_delete BEFORE DELETE ON ${table} BEGIN SELECT RAISE(ABORT, 'secret detail'); END`,
  );

  try {
    return await callback();
  } finally {
    await queryRows("DROP TRIGGER fail_delete");
  }
}
