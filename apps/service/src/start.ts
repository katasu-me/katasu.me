import { createCsrfMiddleware, createMiddleware, createStart } from "@tanstack/react-start";
import { toSafeServerFnError } from "./libs/server-fn-error";
import { securityMiddleware } from "./middleware";

// Server Function はsame-origin前提のRPCなので、クロスサイトからの呼び出しを遮断する
const csrfMiddleware = createCsrfMiddleware({
  filter: (ctx) => ctx.handlerType === "serverFn",
});

// Server Functionから漏れたエラーはフレームワークがそのままログに出すため、入力値やSQLの引数を先に取り除く
const safeErrorMiddleware = createMiddleware({ type: "function" }).server(async ({ next }) => {
  try {
    return await next();
  } catch (error) {
    throw toSafeServerFnError(error);
  }
});

export const startInstance = createStart(() => ({
  functionMiddleware: [safeErrorMiddleware],
  requestMiddleware: [csrfMiddleware, securityMiddleware],
}));
