/* ==========================================================================================================
   27_user_passwords.sql      Look at users and their password STATUS, and change / reset passwords.   Server 127.0.0.1,1433, database LoanShareDB.
   Same users and passwords for BOTH portals (dbo.UserMaster).
   IMPORTANT: a password is never stored - only a salted bcrypt HASH (PasswordHash). It cannot be read back or "decrypted".
              So you can SEE who has a password and when it was changed, and you can SET a new one, but never see the old one.
   Run each block on its own (select it, F5). Use an administrator login in SSMS.
   ========================================================================================================== */
USE LoanShareDB;
GO
/* 1. All users and password status (the hash itself is not shown) */
SELECT UsrBrCode, UsrCode1, UsrName, GrpCd, CodeDesc, Status,
       CASE WHEN PasswordHash IS NULL THEN 'NO PASSWORD SET' ELSE 'password set' END AS PasswordState,
       MustResetPassword, PasswordUpdatedAt
FROM dbo.UserMaster
ORDER BY UsrBrCode, UsrCode1;

/* 2. One user (change the code) */
SELECT UsrBrCode, UsrCode1, UsrName, Status, MustResetPassword, PasswordUpdatedAt,
       CASE WHEN PasswordHash IS NULL THEN 'NO PASSWORD SET' ELSE 'password set' END AS PasswordState
FROM dbo.UserMaster WHERE UsrCode1 = 'AAJ0151';

/* 3. Users who must choose a new password at next sign-in / never set one / not changed for 90 days */
SELECT UsrBrCode, UsrCode1, UsrName, PasswordUpdatedAt FROM dbo.UserMaster WHERE Status = 1 AND (PasswordHash IS NULL OR MustResetPassword = 1 OR PasswordUpdatedAt < DATEADD(DAY, -90, GETDATE()));

/* 4. Who signed in / changed a password lately (portal audit logs) */
SELECT TOP 100 * FROM dbo.SVAuditLog ORDER BY 1 DESC;        -- Share Value portal
SELECT TOP 100 * FROM dbo.PortalAuditLog ORDER BY 1 DESC;    -- Share Security portal

/* 5. FORCE a user to choose a new password at next sign-in (keeps the current password working until then) */
UPDATE dbo.UserMaster SET MustResetPassword = 1 WHERE UsrCode1 = 'AAJ0151';   -- add: AND UsrBrCode = 1  if the code is in several branches

/* 6. SET a password yourself. SQL cannot make the hash, so make it first on the portal PC (in the security portal folder):
        npm run make-hash -- "Temp@2026x" AAJ0151
      then paste the UPDATE it prints, e.g.:                                                                                          */
-- UPDATE dbo.UserMaster SET PasswordHash = N'$2a$10$........paste the hash here........', PasswordUpdatedAt = GETDATE(), MustResetPassword = 1 WHERE UsrCode1 = 'AAJ0151';
-- Give the user the temporary password personally; MustResetPassword = 1 makes the portal ask for a new one at first sign-in.

/* 7. Sign a user out everywhere (after a reset) */
DELETE dbo.SVSession WHERE UsrCode1 = 'AAJ0151';         -- Share Value portal sessions
-- DELETE dbo.PortalSession WHERE UsrCode1 = 'AAJ0151';  -- Share Security portal sessions (table name as in sql\01_schema.sql)

/* 8. Stop / allow a user to sign in at all */
-- UPDATE dbo.UserMaster SET Status = 0 WHERE UsrCode1 = 'AAJ0151';   -- blocked (Status 1 = operative)
-- UPDATE dbo.UserMaster SET Status = 1 WHERE UsrCode1 = 'AAJ0151';

/* Easier alternatives without SQL (security portal folder):
     npm run reset-password -- AAJ0151         random temporary password, shown once, forced change at first sign-in
     npm run issue-passwords                   the same for many users at once                                                    */
