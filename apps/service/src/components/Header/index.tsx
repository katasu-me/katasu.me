import type { PublicUserData } from "@katasu.me/service-db";
import { Link } from "@tanstack/react-router";
import { css } from "styled-system/css";
import type { SystemStyleObject } from "styled-system/types";
import IconSettings from "@/assets/icons/settings.svg?react";
import IconButton from "@/components/IconButton";
import { getUserAvatarUrl } from "@/libs/r2";
import UserIcon from "./UserIcon";

type Props = {
  user: PublicUserData;
  /** ログイン中のユーザーID。本人のページにだけ設定へのリンクを表示する */
  sessionUserId?: string;
  cssProps?: SystemStyleObject;
};

export default function Header({ user, sessionUserId, cssProps }: Props) {
  return (
    <header
      className={css(
        {
          gridColumnStart: "2",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
        },
        cssProps,
      )}
    >
      <UserIcon
        userSlug={user.customUrl || user.id}
        username={user.name}
        iconImage={user.hasAvatar ? getUserAvatarUrl(user.id, user.avatarSetAt) : undefined}
      />

      {user.id === sessionUserId && (
        <IconButton asChild>
          <Link to="/settings" aria-label="設定">
            <IconSettings aria-hidden="true" className={css({ w: "6", h: "6" })} />
          </Link>
        </IconButton>
      )}
    </header>
  );
}
