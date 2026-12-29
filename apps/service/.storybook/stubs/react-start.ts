/**
 * `@tanstack/react-start` の代わりにStorybookで使うスタブ
 *
 * Server Functionのビルド処理を外しているため、本物を読み込むとビルドに失敗する。
 * Storybookにはサーバーがないので、Server Functionの呼び出しは必ず失敗させる
 */
export function createServerFn() {
  const serverFn = async () => {
    throw new Error("StorybookではServer Functionを呼び出せません");
  };

  return Object.assign(serverFn, {
    validator: () => serverFnBuilder,
    handler: () => serverFn,
  });
}

const serverFnBuilder = createServerFn();

export const useServerFn = <T>(serverFn: T): T => serverFn;
