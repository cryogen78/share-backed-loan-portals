/* ==========================================================================================================
   44_share_excel_feed.sql      Run ONCE in SSMS (administrator) on server 127.0.0.1,1433, database LoanShareDB. Safe to re-run (nothing is dropped).
   Written for SQL Server 2008 R2 (no TRY_CONVERT / IIF / CONCAT / THROW).  NOT yet run against your server - send me the Messages tab if anything fails.

   WHAT IT DOES
     Creates the permanent table   dbo.ShareExcelFeed   for the Excel feed file (sheets "NSE", "BSE" ... with the header row):

         Symbol | Name | ISIN | P Close | NF | > | %Chng | %Yr Chng | Open | High | Low | Volume | Time

     Every time a file with these sheets is uploaded in the Share Value portal, ALL its rows are written into this table together with the
     date and time of the upload. Nothing has to be done by hand.

     PRIMARY KEY = Symbol + Name + ISIN.  So the table holds ONE row per share: when a share is uploaded again its row gets the new figures and the
     new upload time (UploadedAt); FirstUploadedAt keeps the day it first appeared. The "NF" column of the sheet is not stored.

   COLUMN MAP (Excel header -> column)
     Symbol -> Symbol      Name -> Name          ISIN -> Isin           P Close -> PClose        > -> Direction (+ / - / =)
     %Chng -> PctChng      %Yr Chng -> PctYrChng Open -> OpenPx         High -> HighPx           Low -> LowPx
     Volume -> Volume      Time -> QuoteTime (text HH:MM:SS; the sheet keeps it as a fraction of a day, 0.3989 = 09:34:28)
     and from the portal:  UploadedAt (date + time of the LAST upload of this share), FirstUploadedAt, UploadedBy, UploadedByName, FileName,
                           UploadId (only when the same file also carried a price sheet that created an upload), SheetName (NSE / BSE ...)
   ========================================================================================================== */
USE LoanShareDB;
GO

/* ---------- 1) the table ---------- */
IF OBJECT_ID(N'dbo.ShareExcelFeed', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.ShareExcelFeed (
        Symbol           VARCHAR(30)    NOT NULL,
        Name             VARCHAR(200)   NOT NULL,
        Isin             VARCHAR(12)    NOT NULL,
        PClose           DECIMAL(24,6)  NULL,        -- P Close
        Direction        VARCHAR(2)     NULL,        -- the ">" column: + up, - down, = unchanged
        PctChng          DECIMAL(24,6)  NULL,        -- %Chng
        PctYrChng        DECIMAL(24,6)  NULL,        -- %Yr Chng
        OpenPx           DECIMAL(24,6)  NULL,        -- Open
        HighPx           DECIMAL(24,6)  NULL,        -- High
        LowPx            DECIMAL(24,6)  NULL,        -- Low
        Volume           DECIMAL(28,4)  NULL,
        QuoteTime        VARCHAR(8)     NULL,        -- Time, as HH:MM:SS
        SheetName        VARCHAR(60)    NULL,        -- sheet of the last upload (NSE / BSE ...)
        UploadedAt       DATETIME       NOT NULL CONSTRAINT DF_ShareExcelFeed_UploadedAt DEFAULT (GETDATE()),       -- date and time of the LAST upload of this share
        FirstUploadedAt  DATETIME       NOT NULL CONSTRAINT DF_ShareExcelFeed_FirstUploadedAt DEFAULT (GETDATE()),  -- date and time it was first uploaded
        UploadedBy       VARCHAR(30)    NULL,
        UploadedByName   VARCHAR(100)   NULL,
        FileName         NVARCHAR(260)  NULL,
        UploadId         INT            NULL,
        CONSTRAINT PK_ShareExcelFeed PRIMARY KEY CLUSTERED (Symbol, Name, Isin)
    );
    PRINT 'Table dbo.ShareExcelFeed created.';
END
ELSE PRINT 'Table dbo.ShareExcelFeed already exists (left as it is).';
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ShareExcelFeed_Isin' AND object_id = OBJECT_ID(N'dbo.ShareExcelFeed'))
    CREATE INDEX IX_ShareExcelFeed_Isin ON dbo.ShareExcelFeed (Isin);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ShareExcelFeed_UploadedAt' AND object_id = OBJECT_ID(N'dbo.ShareExcelFeed'))
    CREATE INDEX IX_ShareExcelFeed_UploadedAt ON dbo.ShareExcelFeed (UploadedAt);
GO

/* ---------- 2) permissions ----------
   The Share Value portal login may read, insert and update the table, but NOT delete from it (the table is permanent).
   Change the name below if DB_USER in the Share Value portal's .env is not portal_app. */
DECLARE @valueLogin sysname = N'portal_app';
DECLARE @sql nvarchar(max) = N'';
IF SUSER_ID(@valueLogin) IS NULL
BEGIN
    RAISERROR('Login %s does not exist on this server. The table was created, but no permission was granted: change the name at the top of this section and run it again.', 16, 1, @valueLogin);
END
ELSE
BEGIN
    IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = @valueLogin) SET @sql += N'CREATE USER ' + QUOTENAME(@valueLogin) + N' FOR LOGIN ' + QUOTENAME(@valueLogin) + N';';
    SET @sql += N'GRANT SELECT, INSERT, UPDATE ON dbo.ShareExcelFeed TO ' + QUOTENAME(@valueLogin) + N';';
    SET @sql += N'DENY DELETE ON dbo.ShareExcelFeed TO ' + QUOTENAME(@valueLogin) + N';';
    -- the read-only Market Watch login (script 30), when it exists, may read the table too
    IF EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'mw_reader')
        SET @sql += N'GRANT SELECT ON dbo.ShareExcelFeed TO mw_reader; DENY INSERT, UPDATE, DELETE ON dbo.ShareExcelFeed TO mw_reader;';
    EXEC (@sql);
    PRINT 'Permissions granted.';
END;
GO

/* ---------- 3) look at the data (nothing is changed) ---------- */
SELECT COUNT(*) AS Shares, MIN(UploadedAt) AS OldestUpload, MAX(UploadedAt) AS NewestUpload FROM dbo.ShareExcelFeed;
-- everything of the latest upload, in sheet order:
-- SELECT * FROM dbo.ShareExcelFeed WHERE UploadedAt = (SELECT MAX(UploadedAt) FROM dbo.ShareExcelFeed) ORDER BY SheetName, Symbol;
-- one share by ISIN or name:
-- SELECT * FROM dbo.ShareExcelFeed WHERE Isin = 'INE742F01042' OR Name LIKE '%ADANI PORTS%';
-- biggest movers of the day:
-- SELECT TOP 20 Symbol, Name, PClose, PctChng, PctYrChng, UploadedAt FROM dbo.ShareExcelFeed ORDER BY ABS(PctChng) DESC;
GO
