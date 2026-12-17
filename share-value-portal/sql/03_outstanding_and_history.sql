/* ==========================================================================================================
   03_outstanding_and_history.sql      Run once in SSMS against LoanShareDB, AFTER 01 and 02. Safe to re-run.
   - adds the "on outstanding balance" columns to the upload snapshots
   - makes sure dbo.BalanceFetchingData exists (your outstanding-balance table: BrCode, AcNo, BalDate, BalOs). If it is
     created here it is EMPTY: load your balances into it (see sql\04_import_examples.sql of the Entry portal). The
     portal uses the latest BalDate of each account and treats a debit (negative) balance as a positive outstanding.
   - lets the portal read the entry history (SecurityMasterHistory) and the balances
   ========================================================================================================== */
USE LoanShareDB;
GO
IF OBJECT_ID(N'dbo.BalanceFetchingData', N'U') IS NULL
CREATE TABLE dbo.BalanceFetchingData (
    BrCode  INT           NOT NULL,
    AcNo    CHAR(32)      NOT NULL,
    BalDate DATETIME      NOT NULL,
    BalOs   DECIMAL(19,4) NOT NULL,
    CONSTRAINT PK_BalanceFetchingData PRIMARY KEY (BrCode, AcNo, BalDate)
);
GO
IF COL_LENGTH(N'dbo.AccountMarginSnapshot', N'OutstandingAmt') IS NULL ALTER TABLE dbo.AccountMarginSnapshot ADD OutstandingAmt DECIMAL(19,4) NULL;
GO
IF COL_LENGTH(N'dbo.AccountMarginSnapshot', N'OsDate')        IS NULL ALTER TABLE dbo.AccountMarginSnapshot ADD OsDate        DATETIME      NULL;
GO
IF COL_LENGTH(N'dbo.AccountMarginSnapshot', N'OsLtvPct')      IS NULL ALTER TABLE dbo.AccountMarginSnapshot ADD OsLtvPct      DECIMAL(19,4) NULL;
GO
IF COL_LENGTH(N'dbo.AccountMarginSnapshot', N'OsMarginPct')   IS NULL ALTER TABLE dbo.AccountMarginSnapshot ADD OsMarginPct   DECIMAL(19,4) NULL;
GO
IF COL_LENGTH(N'dbo.AccountMarginSnapshot', N'OsShortfall')   IS NULL ALTER TABLE dbo.AccountMarginSnapshot ADD OsShortfall   DECIMAL(19,4) NULL;
GO
IF COL_LENGTH(N'dbo.AccountMarginLine', N'AllocOs')     IS NULL ALTER TABLE dbo.AccountMarginLine ADD AllocOs     DECIMAL(19,4) NULL;
GO
IF COL_LENGTH(N'dbo.AccountMarginLine', N'OsLtvPct')    IS NULL ALTER TABLE dbo.AccountMarginLine ADD OsLtvPct    DECIMAL(19,4) NULL;
GO
IF COL_LENGTH(N'dbo.AccountMarginLine', N'OsMarginPct') IS NULL ALTER TABLE dbo.AccountMarginLine ADD OsMarginPct DECIMAL(19,4) NULL;
GO
DECLARE @login sysname = N'portal_app', @sql nvarchar(max) = N'';          -- same login as in 02_permissions.sql
IF SUSER_ID(@login) IS NULL BEGIN RAISERROR('Login %s does not exist. Change @login.', 16, 1, @login); RETURN; END;
SET @sql += N'GRANT SELECT ON dbo.BalanceFetchingData TO ' + QUOTENAME(@login) + N';';
IF OBJECT_ID(N'dbo.SecurityMasterHistory', N'U') IS NOT NULL SET @sql += N'GRANT SELECT ON dbo.SecurityMasterHistory TO ' + QUOTENAME(@login) + N';';
EXEC (@sql);
SELECT (SELECT COUNT(*) FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.AccountMarginSnapshot') AND name IN (N'OutstandingAmt',N'OsDate',N'OsLtvPct',N'OsMarginPct',N'OsShortfall')) AS SnapshotColumns_expect_5,
       (SELECT COUNT(*) FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.AccountMarginLine') AND name IN (N'AllocOs',N'OsLtvPct',N'OsMarginPct')) AS LineColumns_expect_3,
       (SELECT COUNT(*) FROM dbo.BalanceFetchingData) AS BalanceRows,
       (SELECT COUNT(*) FROM dbo.SecurityMasterHistory) AS EntryHistoryRows;
GO
