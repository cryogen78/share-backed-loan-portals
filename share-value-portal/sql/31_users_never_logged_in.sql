/* 31_users_never_logged_in.sql   READ ONLY.  Who has never completed a first sign-in on the portals?   Run in SSMS on LoanShareDB (127.0.0.1,1433).
   Both portals use the same users, so this list is the same for both.  It changes nothing: the passwords are issued with   npm run issue-passwords -- --never-logged-in   */
USE LoanShareDB;
GO
-- how many, by reason
SELECT CASE WHEN PasswordHash IS NULL THEN 'No password yet' ELSE 'Temporary password issued, not used yet' END AS Reason, COUNT(*) AS Users
FROM dbo.UserMaster WHERE Status = 1 AND (PasswordHash IS NULL OR (MustResetPassword = 1 AND PasswordUpdatedAt IS NULL))
GROUP BY CASE WHEN PasswordHash IS NULL THEN 'No password yet' ELSE 'Temporary password issued, not used yet' END;
-- the list (the employee-group filter of the portal, ALLOWED_GRPCDS in .env, is applied by the issue tool itself: users outside it are skipped there)
SELECT UsrBrCode, RTRIM(UsrCode1) AS UserCode, UsrName, GrpCd,
       CASE WHEN PasswordHash IS NULL THEN 'No password yet' ELSE 'Temporary password issued, not used yet' END AS Reason
FROM dbo.UserMaster WHERE Status = 1 AND (PasswordHash IS NULL OR (MustResetPassword = 1 AND PasswordUpdatedAt IS NULL))
ORDER BY UsrBrCode, UsrCode1;
GO
