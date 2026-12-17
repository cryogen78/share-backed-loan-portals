/* ==========================================================================================================
   28_account_history_and_exposure.sql      Run ONCE in SSMS (administrator) on 127.0.0.1,1433 / LoanShareDB.  Safe to run again.   (27-11-2026)
   1) dbo.AccountEventLog  - the account history: ONE ROW for every change to an account's share entries (added, edited, price changed, authorized,
      deleted, restored, data-editor change) with WHO and WHEN and what the LTV % and Margin % of the account were at that moment - on the
      Sanctioned amount, on the Outstanding balance and on the Outstanding Exposure (the higher of the two). It can never be changed or deleted
      (a trigger refuses it). Price uploads are kept per account in dbo.AccountMarginSnapshot (now also with the exposure figures).
   2) Outstanding-exposure columns on AccountMarginSnapshot / AccountMarginLine (so every Excel upload also records exposure LTV and Margin).
   3) Permissions for the portal login(s).
   ========================================================================================================== */
USE LoanShareDB;
GO
IF OBJECT_ID(N'dbo.AccountEventLog', N'U') IS NULL
CREATE TABLE dbo.AccountEventLog (
    EventId        BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_AccountEventLog PRIMARY KEY,
    EventAt        DATETIME       NOT NULL CONSTRAINT DF_AccountEventLog_At DEFAULT (GETDATE()),
    EventType      VARCHAR(20)    NOT NULL,        -- ADDED, EDITED, PRICE_CHANGED, UNITS_CHANGED, AUTHORIZED, DELETED, RESTORED, DBEDIT
    Portal         VARCHAR(10)    NOT NULL CONSTRAINT DF_AccountEventLog_Portal DEFAULT ('ENTRY'),   -- ENTRY = Share Security portal, VALUE = Share Value portal
    BrCode         INT            NOT NULL,
    AcNo           CHAR(32)       NOT NULL,
    SrNo           INT            NULL,
    ShareCo        VARCHAR(100)   NULL,
    ActionBy       VARCHAR(30)    NULL,
    ActionByName   VARCHAR(100)   NULL,
    Detail         NVARCHAR(400)  NULL,            -- what happened, in words
    HistId         BIGINT         NULL,            -- the matching line of dbo.SecurityMasterHistory (units, price, old values)
    ShareValue     DECIMAL(19,4)  NULL,            -- total share market value (listed shares) right after the change
    SancAmt        DECIMAL(19,4)  NULL,
    OutstandingAmt DECIMAL(19,4)  NULL,
    ExposureAmt    DECIMAL(19,4)  NULL,            -- the higher of SancAmt and OutstandingAmt
    ExposureBasis  CHAR(1)        NULL,            -- 'S' = sanction is higher, 'O' = outstanding is higher
    LtvSancPct     DECIMAL(19,4)  NULL,
    MarginSancPct  DECIMAL(19,4)  NULL,
    LtvOsPct       DECIMAL(19,4)  NULL,
    MarginOsPct    DECIMAL(19,4)  NULL,
    LtvExpPct      DECIMAL(19,4)  NULL,
    MarginExpPct   DECIMAL(19,4)  NULL,
    UnauthLines    INT            NULL,            -- share entries of the account still NOT authorised after the change
    AcStatus       VARCHAR(12)    NULL             -- OK / ACTION / NOSANCTION / NOPRICE
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_AccountEventLog_Account' AND object_id = OBJECT_ID(N'dbo.AccountEventLog'))
    CREATE INDEX IX_AccountEventLog_Account ON dbo.AccountEventLog (BrCode, AcNo, EventId);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_AccountEventLog_At' AND object_id = OBJECT_ID(N'dbo.AccountEventLog'))
    CREATE INDEX IX_AccountEventLog_At ON dbo.AccountEventLog (EventAt);
GO
IF OBJECT_ID(N'dbo.trg_AccountEventLog_Immutable', N'TR') IS NOT NULL DROP TRIGGER dbo.trg_AccountEventLog_Immutable;
GO
CREATE TRIGGER dbo.trg_AccountEventLog_Immutable ON dbo.AccountEventLog INSTEAD OF UPDATE, DELETE AS
BEGIN
    RAISERROR('The account history cannot be changed or deleted.', 16, 1);
END;
GO
/* exposure columns on the per-upload tables */
IF COL_LENGTH(N'dbo.AccountMarginSnapshot', N'ExposureAmt')   IS NULL ALTER TABLE dbo.AccountMarginSnapshot ADD ExposureAmt   DECIMAL(19,4) NULL;
IF COL_LENGTH(N'dbo.AccountMarginSnapshot', N'ExposureBasis') IS NULL ALTER TABLE dbo.AccountMarginSnapshot ADD ExposureBasis CHAR(1) NULL;
IF COL_LENGTH(N'dbo.AccountMarginSnapshot', N'ExpLtvPct')     IS NULL ALTER TABLE dbo.AccountMarginSnapshot ADD ExpLtvPct     DECIMAL(19,4) NULL;
IF COL_LENGTH(N'dbo.AccountMarginSnapshot', N'ExpMarginPct')  IS NULL ALTER TABLE dbo.AccountMarginSnapshot ADD ExpMarginPct  DECIMAL(19,4) NULL;
IF COL_LENGTH(N'dbo.AccountMarginSnapshot', N'ExpShortfall')  IS NULL ALTER TABLE dbo.AccountMarginSnapshot ADD ExpShortfall  DECIMAL(19,4) NULL;
IF COL_LENGTH(N'dbo.AccountMarginSnapshot', N'UnauthLines')   IS NULL ALTER TABLE dbo.AccountMarginSnapshot ADD UnauthLines   INT NULL;
IF COL_LENGTH(N'dbo.AccountMarginLine', N'AllocExp')          IS NULL ALTER TABLE dbo.AccountMarginLine ADD AllocExp     DECIMAL(19,4) NULL;
IF COL_LENGTH(N'dbo.AccountMarginLine', N'ExpLtvPct')         IS NULL ALTER TABLE dbo.AccountMarginLine ADD ExpLtvPct    DECIMAL(19,4) NULL;
IF COL_LENGTH(N'dbo.AccountMarginLine', N'ExpMarginPct')      IS NULL ALTER TABLE dbo.AccountMarginLine ADD ExpMarginPct DECIMAL(19,4) NULL;
IF COL_LENGTH(N'dbo.AccountMarginLine', N'AuthStatus')        IS NOT NULL PRINT 'AccountMarginLine.AuthStatus already exists (used for the unauthorised flag).';
GO
/* permissions: the portal logins may read and add history rows, never change them */
DECLARE @logins TABLE (n sysname);
INSERT @logins VALUES (N'portal_app');            -- <<< add the login of the other portal here if it uses a different one: INSERT @logins VALUES (N'xyz');
DECLARE @n sysname, @sql nvarchar(max);
DECLARE c CURSOR LOCAL FAST_FORWARD FOR SELECT n FROM @logins;
OPEN c; FETCH NEXT FROM c INTO @n;
WHILE @@FETCH_STATUS = 0
BEGIN
    IF SUSER_ID(@n) IS NOT NULL
    BEGIN
        SET @sql = N'GRANT SELECT, INSERT ON dbo.AccountEventLog TO ' + QUOTENAME(@n) + N';';
        EXEC (@sql);
    END
    FETCH NEXT FROM c INTO @n;
END
CLOSE c; DEALLOCATE c;
GO
SELECT COUNT(*) AS AccountEventLogRows FROM dbo.AccountEventLog;
GO
