import { useState } from "react";
import { twMerge } from "tailwind-merge";
import { signOut } from "../../libs/auth-client";
import { leaveToTop } from "../../libs/leave-to-top";

type Props = {
  className?: string;
};

export default function SignOutButton({ className }: Props) {
  const [isSigningOut, setIsSigningOut] = useState(false);

  const handleClick = async () => {
    setIsSigningOut(true);

    const isSuccess = await signOut().then(
      ({ error }) => !error,
      () => false,
    );

    if (isSuccess) {
      leaveToTop();
      return;
    }

    alert("ログアウトに失敗しました。時間をおいて再度お試しください");
    setIsSigningOut(false);
  };

  return (
    <button
      className={twMerge(
        "interactive-scale cursor-pointer text-sm text-warm-black-50 transition-all duration-400 ease-magnetic hover:brightness-90",
        className,
      )}
      type="button"
      onClick={handleClick}
      disabled={isSigningOut}
    >
      {isSigningOut ? "ログアウト中…" : "ログアウト"}
    </button>
  );
}
