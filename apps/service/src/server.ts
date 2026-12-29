import serverEntry from "@tanstack/react-start/server-entry";
import { handleUploadQueue } from "@/features/image-upload/queue/handler";
import type { UploadJobMessage } from "@/types/upload";
import { runScheduledJobs } from "./scheduled";

export default {
  fetch: serverEntry.fetch as ExportedHandlerFetchHandler,

  // 投稿処理（モデレーション・本番公開）を同一Worker内のQueueコンシューマで処理する
  async queue(batch: MessageBatch<UploadJobMessage>): Promise<void> {
    await handleUploadQueue(batch);
  },

  // 期限切れのセッションの削除と、退会の後片付けの再試行を1日1回行う
  async scheduled(): Promise<void> {
    await runScheduledJobs();
  },
};
