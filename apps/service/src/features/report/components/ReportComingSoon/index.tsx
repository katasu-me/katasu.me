import IconFlagFilled from "@/assets/icons/flag-filled.svg?react";
import BudouX from "@/components/BudouX";

type Props = {
  title: string;
};

/**
 * 報告ページの準備中表示
 *
 * 外部の埋め込みフォームは使わず、報告に関する情報の収集・送信は行わない
 */
export default function ReportComingSoon({ title }: Props) {
  return (
    <>
      <h1 className="col-start-2 pc:text-4xl text-2xl">
        <IconFlagFilled className="pc:size-12 size-8" />
        <span className="mt-4 pc:mt-6 block">{title}</span>
      </h1>

      <div className="col-start-2 flex min-h-48 flex-col gap-2">
        <p>
          <BudouX>報告フォームは準備中です。</BudouX>
        </p>
        <p className="text-sm text-warm-black-50">
          <BudouX>使えるようになるまで、もうしばらくお待ちください。</BudouX>
        </p>
      </div>
    </>
  );
}
