// @vitest-environment node
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { setupPlatform } from "../../test/platform";
import { CACHE_KEYS, getCached, invalidateCache } from "./cache";

setupPlatform();

const DAY = 60 * 60 * 24;

describe("invalidateCache", () => {
  it("userIdを含むバージョンキーを、キャッシュ本体より長い期限付きで保存する", async () => {
    const key = CACHE_KEYS.user("ttl");

    await getCached(env.CACHE_KV, key, async () => "old");
    await invalidateCache(env.CACHE_KV, key);
    await getCached(env.CACHE_KV, key, async () => "new");

    const { keys } = await env.CACHE_KV.list();
    const ttl = Object.fromEntries(
      keys.map(({ name, expiration }) => [name, (expiration ?? Number.POSITIVE_INFINITY) - Date.now() / 1000]),
    );

    expect(Object.keys(ttl).sort()).toEqual([key, `version:${key}`]);
    expect(ttl[key]).toBeLessThanOrEqual(DAY);
    expect(ttl[`version:${key}`]).toBeGreaterThan(DAY + 60);
    expect(ttl[`version:${key}`]).toBeLessThanOrEqual(DAY * 2);
  });

  it("無効化した後は、古いキャッシュではなく取得し直した値を返す", async () => {
    const key = CACHE_KEYS.user("fresh");
    const fetchFn = vi.fn().mockResolvedValueOnce("old").mockResolvedValueOnce("new");

    expect(await getCached(env.CACHE_KV, key, fetchFn)).toBe("old");
    expect(await getCached(env.CACHE_KV, key, fetchFn)).toBe("old");

    await invalidateCache(env.CACHE_KV, key);

    expect(await getCached(env.CACHE_KV, key, fetchFn)).toBe("new");
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });
});
