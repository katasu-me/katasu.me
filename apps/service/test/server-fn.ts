import { createServerEntry, getResponseHeaders } from "@tanstack/react-start/server";
import { type GenericSchema, parse } from "valibot";

type Validator = GenericSchema | ((data: unknown) => unknown);
type Handler = (ctx: { data: unknown }) => unknown;

/**
 * ビルド時の変換なしで動くcreateServerFn
 *
 * 本物はViteプラグインによる変換が前提のため、検証→処理の順に直接呼び出すだけのものに差し替える
 */
export function createServerFn() {
  let validator: Validator | undefined;

  const builder = {
    validator(value: Validator) {
      validator = value;
      return builder;
    },
    handler(handler: Handler) {
      return async ({ data }: { data?: unknown } = {}) => {
        const input = typeof validator === "function" ? validator(data) : validator ? parse(validator, data) : data;
        return handler({ data: input });
      };
    },
  };

  return builder;
}

type RequestResult<T> = {
  result?: T;
  /** リダイレクトなど、処理が投げた値 */
  thrown?: unknown;
  setCookies: string[];
};

/**
 * TanStack Startのリクエスト文脈の中で処理を実行する（getRequestHeadersやsetCookieが本物のまま動く）
 */
export async function runInRequest<T>(cookie: string, callback: () => Promise<T>): Promise<RequestResult<T>> {
  const output: RequestResult<T> = { setCookies: [] };
  const request = new Request("http://localhost:3000/_serverFn", { headers: { cookie } });

  const entry = createServerEntry({
    fetch: async () => {
      try {
        output.result = await callback();
      } catch (error) {
        output.thrown = error;
      }

      output.setCookies = (getResponseHeaders() as unknown as Headers).getSetCookie();
      return new Response();
    },
  });

  await entry.fetch(request);

  return output;
}
