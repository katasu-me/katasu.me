import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import Button from "@/components/Button";
import Drawer from "@/components/Drawer";
import FormMessage from "@/components/FormMessage";
import Input from "@/components/Input";
import { CONFIRMATION_TEXT } from "@/features/settings/schemas/delete-account";
import { deleteAccountFn } from "../../server-fn/delete-account";

const DELETE_FAILED_MESSAGE = "アカウントの削除に失敗しました。時間をおいて再度お試しください";

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** isCleanupPendingがtrueなら、アカウントは削除済みで、残ったデータは後から自動で削除される */
  onSuccess: (result: { isCleanupPending: boolean }) => void;
};

export default function SeeyouSoonDrawer({ open, onOpenChange, onSuccess }: Props) {
  const deleteAccount = useServerFn(deleteAccountFn);
  const [confirmation, setConfirmation] = useState("");
  const [formError, setFormError] = useState<string>("");
  const [isDeleting, setIsDeleting] = useState(false);

  const isConfirmationValid = confirmation === CONFIRMATION_TEXT;

  const handleDelete = async () => {
    if (!isConfirmationValid) {
      return;
    }

    setFormError("");
    setIsDeleting(true);

    try {
      const formData = new FormData();
      formData.append("confirmation", confirmation);

      // ログインが切れている場合はトップへ移動し、結果は返らない
      const result: Awaited<ReturnType<typeof deleteAccount>> | undefined = await deleteAccount({ data: formData });

      if (result?.success) {
        onSuccess({ isCleanupPending: result.isCleanupPending });
        return;
      }

      setFormError(result?.error ?? "");
    } catch {
      setFormError(DELETE_FAILED_MESSAGE);
    }

    setIsDeleting(false);
  };

  const handleOpenChange = (isOpen: boolean) => {
    if (!isOpen) {
      setConfirmation("");
      setFormError("");
    }

    onOpenChange(isOpen);
  };

  return (
    <Drawer title="アカウントを削除する" open={open} onOpenChange={handleOpenChange} dismissible={!isDeleting}>
      {({ Description, Close }) => (
        <div className="flex flex-col gap-6">
          <Description className="text-sm text-warm-black">
            アカウントを削除すると、投稿した画像やタグなどのデータがすべて削除されます。
            <br />
            この操作は取り消せません。
          </Description>

          {formError && <FormMessage type="error" text={formError} />}

          <div className="space-y-2">
            <p className="text-sm text-warm-black">
              削除を実行するには、以下に
              <span className="mx-1 font-bold">{CONFIRMATION_TEXT}</span>
              と入力してください。
            </p>
            <Input
              type="text"
              value={confirmation}
              onChange={(e) => {
                setConfirmation(e.target.value);
              }}
              placeholder={CONFIRMATION_TEXT}
              aria-label="確認の文言"
              autoComplete="off"
              disabled={isDeleting}
            />
          </div>

          <div className="flex gap-4">
            <Close asChild>
              <Button variant="outline" className="flex-1" disabled={isDeleting}>
                やめる
              </Button>
            </Close>
            <Button
              className="flex-1"
              variant="danger"
              onClick={handleDelete}
              disabled={!isConfirmationValid || isDeleting}
            >
              {isDeleting ? "削除中…" : "削除する"}
            </Button>
          </div>
        </div>
      )}
    </Drawer>
  );
}
