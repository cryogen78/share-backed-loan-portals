/* ==========================================================================================================
   02_permissions.sql        Run once in SSMS (as an administrator) AFTER 01_share_value_tables.sql.
   Gives the SQL login used by the new portal exactly the rights it needs. Set @login below:
     - the same login as the existing portal (portal_app), or
     - (cleaner) a new SQL login of its own, e.g.  CREATE LOGIN sharevalue_app WITH PASSWORD = '...', CHECK_POLICY = ON;
   No DELETE is granted on any business or history table. Price and snapshot history is insert-only.
   ========================================================================================================== */
USE LoanShareDB;
GO
DECLARE @login sysname = N'portal_app';
DECLARE @sql nvarchar(max) = N'';
IF SUSER_ID(@login) IS NULL BEGIN RAISERROR('Login %s does not exist on this server. Create it first or change @login.', 16, 1, @login); RETURN; END;
IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = @login) SET @sql += N'CREATE USER ' + QUOTENAME(@login) + N' FOR LOGIN ' + QUOTENAME(@login) + N';';
SELECT @sql += N'GRANT ' + p + N' ON dbo.' + t + N' TO ' + QUOTENAME(@login) + N';'
FROM (          SELECT N'SELECT'                 AS p, N'SecurityMaster'        AS t
      UNION ALL SELECT N'SELECT',                       N'ShareCompany'
      UNION ALL SELECT N'SELECT',                       N'BranchMaster'
      UNION ALL SELECT N'SELECT, UPDATE',               N'UserMaster'              -- sign-in and password change use the same UserMaster
      UNION ALL SELECT N'SELECT, INSERT, DELETE',       N'SVSession'
      UNION ALL SELECT N'SELECT, INSERT',               N'SVAuditLog'
      UNION ALL SELECT N'SELECT, INSERT',               N'ShareMarketValue'
      UNION ALL SELECT N'SELECT, INSERT',               N'ShareUploadBatch'
      UNION ALL SELECT N'SELECT, INSERT',               N'ShareMarketData'
      UNION ALL SELECT N'SELECT, INSERT',               N'AccountMarginSnapshot'
      UNION ALL SELECT N'SELECT, INSERT',               N'AccountMarginLine') v
WHERE OBJECT_ID(N'dbo.' + t, N'U') IS NOT NULL;   -- SVSession, ShareUploadBatch ... are created later by 20_v2_schema.sql; 22_v2_permissions.sql grants them then
-- core tables: in the new layout dbo.CoreAccount / dbo.CoreSanction are SYNONYMS to COREBANKDB (a column-level GRANT on a synonym is impossible: error 15151);
-- the SELECT right lives in COREBANKDB and is given by script 00_setup_LoanShareDB_and_core_link. Only a real local table gets the column-level grant.
IF OBJECT_ID(N'dbo.CoreAccount', N'U') IS NOT NULL SET @sql += N'GRANT SELECT (LBrCode, PrdAcctId, CustNo, LongName)          ON dbo.CoreAccount TO ' + QUOTENAME(@login) + N';';
IF OBJECT_ID(N'dbo.CoreSanction', N'U') IS NOT NULL SET @sql += N'GRANT SELECT (LBrCode, PrdAcctId, EffFromDate, TotSancLimit) ON dbo.CoreSanction TO ' + QUOTENAME(@login) + N';';
EXEC (@sql);
PRINT 'Permissions granted to ' + @login;
GO
