/* ==========================================================================================================
   25_dbedit_changelog.sql      OPTIONAL. Run once in SSMS (administrator) on 127.0.0.1,1433 / LoanShareDB, after 20-22.
   Switches on the "Data editor" of the Share Value portal (tab Database): authorized administrators can correct or delete rows of a few tables
   directly from the portal. EVERY change is written to dbo.DbChangeLog (who, when, table, which row, the old and the new values, the reason) and
   - for share entries - also to SecurityMasterHistory, so it shows in the history of BOTH portals.
   dbo.DbChangeLog can never be changed or deleted (a trigger refuses it).
   The data lives where all the other tables live: server 127.0.0.1,1433, database LoanShareDB.
   Who may use the editor is set in the portal's .env:  SV_DBADMIN_USERCODES=ABC0001,XYZ0002   (empty = nobody; the editor stays off)
   ========================================================================================================== */
USE LoanShareDB;
GO
IF OBJECT_ID(N'dbo.DbChangeLog', N'U') IS NULL
CREATE TABLE dbo.DbChangeLog (
    ChangeId      BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_DbChangeLog PRIMARY KEY,
    ChangedAt     DATETIME       NOT NULL CONSTRAINT DF_DbChangeLog_At DEFAULT (GETDATE()),
    ChangedBy     VARCHAR(30)    NOT NULL,
    ChangedByName VARCHAR(100)   NULL,
    Portal        VARCHAR(10)    NOT NULL CONSTRAINT DF_DbChangeLog_Portal DEFAULT ('VALUE'),
    TableName     VARCHAR(60)    NOT NULL,
    Operation     VARCHAR(10)    NOT NULL CONSTRAINT CK_DbChangeLog_Op CHECK (Operation IN ('UPDATE', 'DELETE', 'INSERT')),
    RowKey        NVARCHAR(1000) NOT NULL,          -- the key of the row, as JSON
    OldValues     NVARCHAR(MAX)  NULL,              -- the whole row before (UPDATE / DELETE), as JSON
    NewValues     NVARCHAR(MAX)  NULL,              -- the whole row after (UPDATE / INSERT), as JSON
    Reason        NVARCHAR(300)  NOT NULL,
    IpAddress     VARCHAR(64)    NULL
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_DbChangeLog_Table' AND object_id = OBJECT_ID(N'dbo.DbChangeLog'))
    CREATE INDEX IX_DbChangeLog_Table ON dbo.DbChangeLog (TableName, ChangeId);
GO
IF OBJECT_ID(N'dbo.trg_DbChangeLog_Immutable', N'TR') IS NOT NULL DROP TRIGGER dbo.trg_DbChangeLog_Immutable;
GO
CREATE TRIGGER dbo.trg_DbChangeLog_Immutable ON dbo.DbChangeLog INSTEAD OF UPDATE, DELETE AS
BEGIN
    RAISERROR('The database change log cannot be changed or deleted.', 16, 1);
END;
GO
DECLARE @l sysname = N'portal_app', @sql nvarchar(max) = N'';          -- the login of the Share Value portal
IF SUSER_ID(@l) IS NULL BEGIN RAISERROR('Login %s does not exist. Change @l.', 16, 1, @l); RETURN; END;
DECLARE @q nvarchar(300) = QUOTENAME(@l);
SET @sql += N'GRANT SELECT, INSERT ON dbo.DbChangeLog TO ' + @q + N';';
SET @sql += N'GRANT INSERT ON dbo.SecurityMasterHistory TO ' + @q + N';';
-- the tables the editor may change, and only these columns:
SET @sql += N'GRANT UPDATE (ShareUnit, ShareAmt, TotShareAmt, TotShareAmtEffDate, SancAmt, Status, MakerName, CheckerName, CheckerDate, ModifiedBy, ModifiedDate), DELETE ON dbo.SecurityMaster TO ' + @q + N';';
SET @sql += N'GRANT UPDATE (ListingStatus, LastPrice, LastPriceAt, DelistedOn), DELETE ON dbo.ShareCompany TO ' + @q + N';';
SET @sql += N'GRANT UPDATE (SharMktVal), DELETE ON dbo.ShareMarketValue TO ' + @q + N';';
IF OBJECT_ID(N'dbo.BalanceFetchingData', N'U') IS NOT NULL SET @sql += N'GRANT INSERT, UPDATE (BalOs), DELETE ON dbo.BalanceFetchingData TO ' + @q + N';';
EXEC (@sql);
SELECT N'Data editor ready' AS Result, (SELECT COUNT(*) FROM dbo.DbChangeLog) AS ChangesLoggedSoFar;
GO
