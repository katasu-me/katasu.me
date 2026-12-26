import serverEntry from "@tanstack/react-start/server-entry";
import { cleanupExpiredAuthRecords } from "@/features/auth/libs/cleanup";
import { handleUploadQueue } from "@/features/image-upload/queue/handler";
import type { UploadJobMessage } from "@/types/upload";

export default {
  fetch: serverEntry.fetch as ExportedHandlerFetchHandler,

  // 投稿処理（モデレーション・本番公開）を同一Worker内のQueueコンシューマで処理する
  async queue(batch: MessageBatch<UploadJobMessage>): Promise<void> {
    await handleUploadQueue(batch);
  },

  // 期限切れのセッションなどを1日1回削除する（実行時刻はwrangler設定のcrons）
  async scheduled(): Promise<void> {
    await cleanupExpiredAuthRecords();
  },
};
