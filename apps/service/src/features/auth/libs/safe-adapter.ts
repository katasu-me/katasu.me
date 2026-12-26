import { stripQueryParams } from "@katasu.me/service-db";

type AdapterFactory<Options, Adapter> = (options: Options) => Adapter;

/**
 * アダプターが投げるエラーからSQLの引数を取り除く
 *
 * Better Authと内部のルーターは、DBのエラーをそのままログに出す経路をいくつも持つ。
 * 引数にはメールアドレスやセッショントークンが含まれるため、発生元で取り除く
 */
export function withSafeErrors<Options, Adapter extends object>(
  createAdapter: AdapterFactory<Options, Adapter>,
): AdapterFactory<Options, Adapter> {
  return (options) => wrapAdapter(createAdapter(options));
}

function wrapAdapter<Adapter extends object>(adapter: Adapter): Adapter {
  return new Proxy(adapter, {
    get(target, key, receiver) {
      const value = Reflect.get(target, key, receiver);

      if (typeof value !== "function") {
        return value;
      }

      return async (...args: unknown[]) => {
        // transactionのコールバックに渡されるアダプターも包む
        const wrappedArgs =
          key === "transaction" && typeof args[0] === "function"
            ? [wrapTransactionCallback(args[0] as (trx: object) => unknown), ...args.slice(1)]
            : args;

        try {
          return await value.apply(target, wrappedArgs);
        } catch (error) {
          throw stripQueryParams(error);
        }
      };
    },
  });
}

function wrapTransactionCallback(callback: (trx: object) => unknown) {
  return (trx: object) => callback(wrapAdapter(trx));
}
