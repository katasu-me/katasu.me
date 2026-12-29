/** Workersの実行環境とサーバー側にしかない処理の代わりにStorybookで使うスタブ（Storybookからは呼び出されない） */
const unavailable = () => {
  throw new Error("Storybookではサーバー側の処理を利用できません");
};

export const env = {};
export const waitUntil = unavailable;

export const getRequestHeaders = unavailable;
export const setCookie = unavailable;
