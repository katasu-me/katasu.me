import { useState } from "react";
import { css } from "styled-system/css";
import type { SystemStyleObject } from "styled-system/types";
import Button from "@/components/Button";
import { signOut } from "../../libs/auth-client";

type Props = {
  onSuccess: () => void;
  cssProps?: SystemStyleObject;
};

export default function SignOutButton({ onSuccess, cssProps }: Props) {
  const [isSigningOut, setIsSigningOut] = useState(false);
  const [hasError, setHasError] = useState(false);

  const handleClick = async () => {
    setHasError(false);
    setIsSigningOut(true);

    const isSuccess = await signOut().then(
      ({ error }) => !error,
      () => false,
    );

    if (isSuccess) {
      onSuccess();
      return;
    }

    setHasError(true);
    setIsSigningOut(false);
  };

  return (
    <div className={css({ display: "flex", flexDirection: "column", gap: "2" }, cssProps)}>
      <Button onClick={handleClick} disabled={isSigningOut}>
        {isSigningOut ? "ログアウト中…" : "ログアウト"}
      </Button>
      <p role="alert" className={css({ color: "red.700", fontSize: "sm", lineHeight: "5" })}>
        {hasError && "ログアウトに失敗しました。時間をおいて再度お試しください"}
      </p>
    </div>
  );
}
