import { describe, expect, it } from "vitest";
import { buildCsp } from "./csp";

describe("buildCsp", () => {
  it("外部サイトへの通信と埋め込みを許可しない", () => {
    const directives = buildCsp("nonce", false).split("; ");

    expect(directives).toContain("default-src 'self'");
    expect(directives).toContain("connect-src 'self'");
    // 指定がなければ default-src の 'self' が適用される
    expect(directives.filter((directive) => /^(frame|child)-src/.test(directive))).toEqual([]);
  });
});
