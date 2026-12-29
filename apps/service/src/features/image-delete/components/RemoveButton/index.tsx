import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState } from "react";
import { twMerge } from "tailwind-merge";
import IconTrash from "@/assets/icons/trash.svg?react";
import Button from "@/components/Button";
import { TAG_PAGE_QUERY_KEY } from "@/features/gallery/server-fn/tag-page";
import { USER_IMAGE_COUNT_QUERY_KEY } from "@/features/gallery/server-fn/user-image-count";
import { USER_PAGE_QUERY_KEY } from "@/features/gallery/server-fn/user-page";
import { IMAGE_PAGE_QUERY_KEY } from "@/features/image-view/server-fn/image-page";
import { deleteImageFn } from "../../server-fn/delete-image";

const DELETE_FAILED_MESSAGE = "画像の削除に失敗しました";

/** 削除した画像が含まれうる一覧のキャッシュ */
const GALLERY_QUERY_KEYS = [USER_PAGE_QUERY_KEY, USER_IMAGE_COUNT_QUERY_KEY, TAG_PAGE_QUERY_KEY];

type Props = {
  imageId: string;
  className?: string;
};

export default function RemoveButton({ imageId, className }: Props) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const deleteImage = useServerFn(deleteImageFn);
  const [isDeleting, setIsDeleting] = useState(false);

  const handleDeleteClick = async () => {
    const confirmResult = window.confirm("この画像を削除しますか？ （もとに戻せません！）");

    if (!confirmResult) {
      return;
    }

    setIsDeleting(true);

    // ログインが切れている場合はトップへ移動し、結果は返らない
    let result: Awaited<ReturnType<typeof deleteImage>> | undefined;

    try {
      result = await deleteImage({ data: { imageId } });
    } catch {
      alert(DELETE_FAILED_MESSAGE);
      setIsDeleting(false);
      return;
    }

    if (!result?.success) {
      if (result) {
        alert(`${DELETE_FAILED_MESSAGE}: ${result.error}`);
      }

      setIsDeleting(false);
      return;
    }

    // 削除した画像が一覧に残らないよう、表示していない一覧は破棄し、表示中の一覧は取得し直す
    await Promise.all(
      GALLERY_QUERY_KEYS.map((key) => {
        queryClient.removeQueries({ queryKey: [key], type: "inactive" });
        return queryClient.invalidateQueries({ queryKey: [key] });
      }),
    );

    // 「戻る」で削除済みの画像ページへ戻らないよう、履歴を置き換える
    await navigate({ to: result.redirectTo, replace: true });

    queryClient.removeQueries({ queryKey: [IMAGE_PAGE_QUERY_KEY, imageId] });
  };

  return (
    <Button
      className={twMerge("flex items-center gap-1", className)}
      variant="danger"
      onClick={handleDeleteClick}
      disabled={isDeleting}
    >
      <IconTrash aria-hidden="true" className="h-4 w-4" />
      {isDeleting ? "削除中..." : "削除する"}
    </Button>
  );
}
