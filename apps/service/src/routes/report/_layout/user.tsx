import { createFileRoute } from "@tanstack/react-router";
import ReportComingSoon from "@/features/report/components/ReportComingSoon";
import { generateMetadata } from "@/libs/meta";

export const Route = createFileRoute("/report/_layout/user")({
  component: () => <ReportComingSoon title="ユーザーを報告" />,
  head: () => {
    return {
      meta: generateMetadata({
        pageTitle: "ユーザーを報告",
        noindex: true,
      }),
    };
  },
});
