import { type FormEvent, type PropsWithChildren, useId, useRef, useState } from "react";
import { css } from "styled-system/css";
import * as v from "valibot";
import Button from "@/components/Button";
import Drawer from "@/components/Drawer";
import { CONFIRMATION_TEXT, deleteAccountSchema } from "../../schemas/delete-account";
import type { DeleteAccountResult } from "../../server-fn/delete-account";

const DELETE_FAILED_MESSAGE = "アカウントの削除に失敗しました。時間をおいて再度お試しください";

type Props = PropsWithChildren<{
  deleteAccount: (options: { data: FormData }) => Promise<DeleteAccountResult>;
  onSuccess: (result: { isCleanupPending: boolean }) => void;
}>;

export default function SeeyouSoonDrawer({ deleteAccount, onSuccess, children }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const errorId = useId();
  const [isOpen, setIsOpen] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState("");
  const [isDeleting, setIsDeleting] = useState(false);

  const handleOpenChange = (open: boolean) => {
    setIsOpen(open);

    if (!open) {
      setConfirmation("");
      setError("");
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();

    const validation = v.safeParse(deleteAccountSchema, { confirmation });

    if (!validation.success) {
      setError(validation.issues[0].message);
      inputRef.current?.focus();
      return;
    }

    setError("");
    setIsDeleting(true);

    try {
      const formData = new FormData();
      formData.append("confirmation", confirmation);

      const result = await deleteAccount({ data: formData });

      if (result.success) {
        onSuccess({ isCleanupPending: result.isCleanupPending });
        return;
      }

      setError(result.error);
    } catch {
      setError(DELETE_FAILED_MESSAGE);
    }

    setIsDeleting(false);
  };

  return (
    <Drawer
      title="アカウントを削除する"
      triggerChildren={children}
      open={isOpen}
      onOpenChange={handleOpenChange}
      dismissible={!isDeleting}
    >
      {({ Description, Close }) => (
        <form className={css({ display: "flex", flexDirection: "column", gap: "6" })} onSubmit={handleSubmit}>
          <Description className={css({ fontSize: "sm", lineHeight: "6" })}>
            アカウントと、投稿した画像やタグがすべて削除されます。
            <br />
            この操作は取り消せません。
          </Description>

          <div className={css({ display: "flex", flexDirection: "column", gap: "2" })}>
            <label htmlFor={inputId} className={css({ fontSize: "sm", lineHeight: "6" })}>
              確認のため「{CONFIRMATION_TEXT}」と入力してください
            </label>
            <input
              ref={inputRef}
              id={inputId}
              name="confirmation"
              type="text"
              autoComplete="off"
              required
              value={confirmation}
              onChange={(event) => {
                setConfirmation(event.target.value);
                setError("");
              }}
              readOnly={isDeleting}
              aria-invalid={error !== ""}
              aria-describedby={error ? errorId : undefined}
              className={css({
                w: "full",
                rounded: "md",
                borderWidth: "1px",
                borderColor: "warm-black-50",
                bg: "warm-white",
                px: "3",
                py: "3",
                fontSize: "base",
                lineHeight: "6",
                transition: "border-color 400ms token(easings.magnetic)",
                _focus: { borderColor: "warm-black" },
              })}
            />
            <p id={errorId} role="alert" className={css({ color: "red.700", fontSize: "sm", lineHeight: "5" })}>
              {error}
            </p>
          </div>

          <div className={css({ display: "flex", gap: "4" })}>
            <Close asChild>
              <Button type="button" cssProps={css.raw({ flex: "1" })} disabled={isDeleting}>
                やめる
              </Button>
            </Close>
            <Button type="submit" variant="danger" cssProps={css.raw({ flex: "1" })} disabled={isDeleting}>
              {isDeleting ? "削除中…" : "削除する"}
            </Button>
          </div>
        </form>
      )}
    </Drawer>
  );
}
