/* ==========================================================================================================
   30_marketwatch_readonly.sql      Sample Co-operative Bank - Market Watch
   Creates a READ-ONLY SQL login (mw_reader) for the Market Watch portal. It can read only the three tables that hold the share prices:
       dbo.ShareUploadBatch   (when / which file was uploaded)
       dbo.ShareMarketData    (every row of every uploaded price file)
       dbo.ShareCompany       (the company list, listed / delisted)
   It cannot read accounts, customers, loans, SecurityMaster, UserMaster or passwords, and it cannot write anything.
   Run in SSMS on server 127.0.0.1,1433 as an administrator, ONCE. Safe to run again (nothing is dropped or deleted).
   Written for SQL Server 2008 R2.  NOT yet run against your server - read the Messages tab and send me any error text.
   ==========================================================================================================
   >>> STEP 1: put a password of your own on the next line, then press F5.  Use the same password in .env as DB_PASSWORD. <<< */
USE LoanShareDB;
DECLARE @pwd NVARCHAR(128), @sql NVARCHAR(600);
SET @pwd = N'ChangeMe-Before-Running-1';   -- <<< replace with a strong password of your own (12+ characters), then use the same one as DB_PASSWORD in .env

IF @pwd = N'ChangeMe-Before-Running-1'
BEGIN
    RAISERROR('Edit the line  SET @pwd = ...  and put your own password there first. Nothing was created.', 16, 1);
    RETURN;
END;

IF NOT EXISTS (SELECT 1 FROM sys.server_principals WHERE name = N'mw_reader')
BEGIN
    SET @sql = N'CREATE LOGIN mw_reader WITH PASSWORD = N''' + REPLACE(@pwd, N'''', N'''''') + N''', DEFAULT_DATABASE = LoanShareDB, CHECK_POLICY = OFF';
    EXEC (@sql);
    PRINT 'Login mw_reader created.';
END
ELSE PRINT 'Login mw_reader already exists (its password was NOT changed).';

IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'mw_reader')
    CREATE USER mw_reader FOR LOGIN mw_reader;

IF OBJECT_ID(N'dbo.ShareUploadBatch', N'U') IS NULL OR OBJECT_ID(N'dbo.ShareMarketData', N'U') IS NULL OR OBJECT_ID(N'dbo.ShareCompany', N'U') IS NULL
BEGIN
    RAISERROR('ShareUploadBatch, ShareMarketData or ShareCompany is missing - run the Share Value portal scripts (01-03, 20-22) first. No permission was granted.', 16, 1);
    RETURN;
END;

GRANT SELECT ON dbo.ShareUploadBatch TO mw_reader;
GRANT SELECT ON dbo.ShareMarketData  TO mw_reader;
GRANT SELECT ON dbo.ShareCompany     TO mw_reader;
DENY INSERT, UPDATE, DELETE ON dbo.ShareUploadBatch TO mw_reader;
DENY INSERT, UPDATE, DELETE ON dbo.ShareMarketData  TO mw_reader;
DENY INSERT, UPDATE, DELETE ON dbo.ShareCompany     TO mw_reader;
IF OBJECT_ID(N'dbo.ShareExcelFeed', N'U') IS NOT NULL   -- ISIN list of the uploaded share file (sql 44), read by Market Watch
BEGIN
    GRANT SELECT ON dbo.ShareExcelFeed TO mw_reader;
    DENY INSERT, UPDATE, DELETE ON dbo.ShareExcelFeed TO mw_reader;
END;

/* STEP 2: check - this lists everything mw_reader may do (expect only SELECT on the three tables, plus DENY rows) */
SELECT OBJECT_NAME(major_id) AS TableName, permission_name AS Permission, state_desc AS State
FROM sys.database_permissions WHERE grantee_principal_id = USER_ID(N'mw_reader') AND class = 1 ORDER BY 1, 2;
