import { eq, or } from "drizzle-orm";

import type { AnyD1Database } from "drizzle-orm/d1";
import { createDBActionError } from "../lib/error";
import { type User, user } from "../schema";
import type { ActionResult } from "../types/error";
import { getDB } from "./db";
import { fetchTotalImageCountByUserId } from "./image/fetch";

export type UserWithMaxPhotos = User & {
  plan: {
    maxPhotos: number;
  };
};

export type PublicUserData = Pick<
  UserWithMaxPhotos,
  "id" | "name" | "customUrl" | "avatarSetAt" | "bannedAt" | "termsAgreedAt" | "privacyPolicyAgreedAt" | "plan"
> & {
  hasAvatar: boolean;
};

/**
 * ユーザーIDから公開可能なユーザー情報を取得する
 * @param dbInstance D1インスタンス
 * @param userId ユーザーID
 * @returns ユーザー情報、存在しない場合はundefined
 */
export async function fetchPublicUserDataById(
  dbInstance: AnyD1Database,
  userId: string,
): Promise<ActionResult<PublicUserData | undefined>> {
  try {
    const db = getDB(dbInstance);

    const rawResult = await db.query.user.findFirst({
      where: (u) => eq(u.id, userId),
      columns: {
        id: true,
        name: true,
        customUrl: true,
        avatarSetAt: true,
        bannedAt: true,
        termsAgreedAt: true,
        privacyPolicyAgreedAt: true,
      },
      with: {
        plan: {
          columns: {
            maxPhotos: true,
          },
        },
      },
    });

    return {
      success: true,
      data: rawResult
        ? {
            ...rawResult,
            hasAvatar: rawResult.avatarSetAt !== null,
          }
        : undefined,
    };
  } catch (error) {
    return createDBActionError("ユーザーの取得に失敗しました", error);
  }
}

/**
 * ユーザーIDからユーザーを取得する
 * @param dbInstance D1インスタンス
 * @param userId ユーザーID
 * @returns ユーザー情報、存在しない場合はundefined
 */
export async function fetchUserById(
  dbInstance: AnyD1Database,
  userId: string,
): Promise<ActionResult<UserWithMaxPhotos | undefined>> {
  try {
    const db = getDB(dbInstance);

    const result = await db.query.user.findFirst({
      where: (u) => eq(u.id, userId),
      with: {
        plan: {
          columns: {
            maxPhotos: true,
          },
        },
      },
    });

    return {
      success: true,
      data: result,
    };
  } catch (error) {
    return createDBActionError("ユーザーの取得に失敗しました", error);
  }
}

export type UserImageStatus = {
  maxPhotos: number;
  uploadedPhotos: number;
};

/**
 * ユーザーの画像投稿状況を取得する
 * @param dbInstance D1インスタンス
 * @param userId ユーザーID
 * @returns ユーザーの画像投稿状況、存在しない場合はundefined
 */
export async function fetchUserImageStatus(
  dbInstance: AnyD1Database,
  userId: string,
): Promise<ActionResult<UserImageStatus | undefined>> {
  try {
    const db = getDB(dbInstance);

    const userInfo = await db.query.user.findFirst({
      where: (u) => eq(u.id, userId),
      with: {
        plan: {
          columns: {
            maxPhotos: true,
          },
        },
      },
    });

    if (!userInfo) {
      return {
        success: true,
        data: undefined,
      };
    }

    const uploadedPhotosResult = await fetchTotalImageCountByUserId(dbInstance, userId);

    if (!uploadedPhotosResult.success) {
      return {
        success: false,
        error: uploadedPhotosResult.error,
      };
    }

    return {
      success: true,
      data: {
        maxPhotos: userInfo.plan.maxPhotos,
        uploadedPhotos: uploadedPhotosResult.data,
      },
    };
  } catch (error) {
    return createDBActionError("ユーザーの画像投稿状況の取得に失敗しました", error);
  }
}

/**
 * ユーザーが存在するかを確認する（退会済みかどうかの判定用）
 * @param dbInstance D1インスタンス
 * @param userId ユーザーID
 * @returns 存在する場合true
 */
export async function checkUserExists(dbInstance: AnyD1Database, userId: string): Promise<ActionResult<boolean>> {
  try {
    const result = await getDB(dbInstance).select({ id: user.id }).from(user).where(eq(user.id, userId)).get();

    return {
      success: true,
      data: result !== undefined,
    };
  } catch (error) {
    return createDBActionError("ユーザーの存在確認に失敗しました", error);
  }
}

/**
 * ユーザー情報を更新する
 * @param dbInstance D1インスタンス
 * @param userId ユーザーID
 * @param updateData 更新データ
 * @returns 更新後のユーザー情報
 */
export async function updateUser(
  dbInstance: AnyD1Database,
  userId: string,
  updateData: Partial<Omit<User, "id">>,
): Promise<ActionResult<User | undefined>> {
  try {
    const db = getDB(dbInstance);

    const updatedUser = await db.update(user).set(updateData).where(eq(user.id, userId)).returning().get();

    return {
      success: true,
      data: updatedUser,
    };
  } catch (error) {
    return createDBActionError("ユーザー情報の更新に失敗しました", error);
  }
}

/**
 * ユーザーをBANする
 * @param dbInstance D1インスタンス
 * @param userId ユーザーID
 * @returns 更新後のユーザー情報
 */
export async function banUser(dbInstance: AnyD1Database, userId: string): Promise<ActionResult<User | undefined>> {
  try {
    const db = getDB(dbInstance);

    const result = await db
      .update(user)
      .set({
        bannedAt: new Date(),
      })
      .where(eq(user.id, userId))
      .returning()
      .get();

    return {
      success: true,
      data: result,
    };
  } catch (error) {
    return createDBActionError("ユーザーのBAN処理に失敗しました", error);
  }
}

/**
 * ユーザーを削除する
 * @param dbInstance D1インスタンス
 * @param userId ユーザーID
 * @returns 削除結果
 */
export async function deleteUser(dbInstance: AnyD1Database, userId: string): Promise<ActionResult<void>> {
  try {
    const db = getDB(dbInstance);

    await db.delete(user).where(eq(user.id, userId));

    return {
      success: true,
      data: undefined,
    };
  } catch (error) {
    return createDBActionError("ユーザーの削除に失敗しました", error);
  }
}

/**
 * customUrlまたはuserIdから公開可能なユーザー情報を取得する
 * customUrlを優先して検索し、見つからなければuserIdとして検索する
 * @param dbInstance D1インスタンス
 * @param userSlug customUrlまたはuserId
 * @returns ユーザー情報と、どちらで見つかったかのフラグ
 */
export async function fetchPublicUserDataByUserSlug(
  dbInstance: AnyD1Database,
  userSlug: string,
): Promise<ActionResult<{ user: PublicUserData; foundByCustomUrl: boolean } | undefined>> {
  try {
    const db = getDB(dbInstance);

    // customUrl または id で検索
    const rawResult = await db.query.user.findFirst({
      where: (u) => or(eq(u.customUrl, userSlug), eq(u.id, userSlug)),
      columns: {
        id: true,
        name: true,
        customUrl: true,
        avatarSetAt: true,
        bannedAt: true,
        termsAgreedAt: true,
        privacyPolicyAgreedAt: true,
      },
      with: {
        plan: {
          columns: {
            maxPhotos: true,
          },
        },
      },
    });

    if (!rawResult) {
      return {
        success: true,
        data: undefined,
      };
    }

    const foundByCustomUrl = rawResult.customUrl === userSlug;

    return {
      success: true,
      data: {
        user: {
          ...rawResult,
          hasAvatar: rawResult.avatarSetAt !== null,
        },
        foundByCustomUrl,
      },
    };
  } catch (error) {
    return createDBActionError("ユーザーの取得に失敗しました", error);
  }
}

/**
 * customUrlが利用可能かどうかをチェックする
 * @param dbInstance D1インスタンス
 * @param customUrl チェックするcustomUrl
 * @param excludeUserId 除外するユーザーID（自分自身の更新時に使用）
 * @returns 利用可能な場合true
 */
export async function isCustomUrlAvailable(
  dbInstance: AnyD1Database,
  customUrl: string,
  excludeUserId?: string,
): Promise<ActionResult<boolean>> {
  try {
    const db = getDB(dbInstance);

    const existingUser = await db.query.user.findFirst({
      where: (u) => eq(u.customUrl, customUrl),
      columns: {
        id: true,
      },
    });

    if (!existingUser) {
      return {
        success: true,
        data: true,
      };
    }

    if (excludeUserId && existingUser.id === excludeUserId) {
      return {
        success: true,
        data: true,
      };
    }

    return {
      success: true,
      data: false,
    };
  } catch (error) {
    return createDBActionError("customUrlの確認に失敗しました", error);
  }
}
