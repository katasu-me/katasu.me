import { createFileRoute } from "@tanstack/react-router";
import ReportComingSoon from "@/features/report/components/ReportComingSoon";
import { generateMetadata } from "@/libs/meta";

export const Route = createFileRoute("/report/_layout/image")({
  component: () => <ReportComingSoon title="投稿を報告" />,
  head: () => {
    return {
      meta: generateMetadata({
        pageTitle: "投稿を報告",
        noindex: true,
      }),
    };
  },
});
