/* Run in SSMS as a SQL Server administrator, against LoanShareDB.
   Set @acct to the Windows account that runs the Node app (DOMAIN\name).
   If that account is a sysadmin (normal on a dev PC) it already has full access and this script does nothing.
   For production use a dedicated least-privilege service account. DELETE is not granted on any business table. SecurityMaster needs UPDATE (edit / authorize); SecurityMasterHistory is insert-only. Run 06_security_history.sql before this script. */
USE LoanShareDB;
GO
DECLARE @acct sysname = N'SAMPLEL\administrator', @sql nvarchar(max) = N'';
-- the Windows login is needed only when the portal runs with DB_AUTH=windows. With DB_AUTH=sql (portal_app) this script may be skipped: script 00_setup_LoanShareDB_and_core_link / 22 grant portal_app.
IF SUSER_ID(@acct) IS NULL
BEGIN TRY
    SET @sql = N'USE master; CREATE LOGIN ' + QUOTENAME(@acct) + N' FROM WINDOWS;';
    EXEC (@sql); SET @sql = N'';
END TRY
BEGIN CATCH
    PRINT 'Windows account ' + @acct + ' cannot be created as a login on this server (' + ERROR_MESSAGE() + '). Skipped - not needed for DB_AUTH=sql.';
END CATCH
IF SUSER_ID(@acct) IS NULL
    PRINT 'No login for ' + @acct + ': nothing to grant.';
ELSE IF ISNULL(IS_SRVROLEMEMBER(N'sysadmin', @acct), 0) = 1
    PRINT 'Account is a sysadmin (dbo): nothing to grant.';
ELSE
BEGIN
    IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = @acct) SET @sql += N'CREATE USER ' + QUOTENAME(@acct) + N' FOR LOGIN ' + QUOTENAME(@acct) + N';';
    -- only the tables that exist (06_security_history.sql and LoanShareDB_portal_login_tables_fix.sql create some of them)
    SELECT @sql += N'GRANT ' + p + N' ON dbo.' + t + N' TO ' + QUOTENAME(@acct) + N';'
    FROM (VALUES (N'SELECT, INSERT, UPDATE', N'SecurityMaster'), (N'SELECT, INSERT', N'SecurityMasterHistory'), (N'SELECT', N'ShareCompany'), (N'SELECT', N'BranchMaster'),
                 (N'SELECT, UPDATE', N'UserMaster'),
                 (N'SELECT, INSERT, DELETE', N'PortalSession'), (N'SELECT, INSERT', N'PortalAuditLog')) v(p, t)
    WHERE OBJECT_ID(N'dbo.' + t, N'U') IS NOT NULL;
    EXEC (@sql);
    PRINT 'Permissions granted.';
END;
GO
