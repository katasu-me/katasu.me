-- 保存済みのメールアドレスを、GoogleのアカウントIDから作った仮名に置き換える（一度きりの移行用。元には戻せない）
--
-- 何度実行しても結果は変わらない。
-- Googleのアカウントがないユーザーが1人でもいると、何も変更せずに失敗する
UPDATE user
SET email = 'google-' || (
  SELECT accountId FROM account
  WHERE account.userId = user.id AND account.providerId = 'google'
  ORDER BY account.createdAt, account.id
  LIMIT 1
) || '@users.katasu.invalid'
WHERE email NOT LIKE 'google-%@users.katasu.invalid';
