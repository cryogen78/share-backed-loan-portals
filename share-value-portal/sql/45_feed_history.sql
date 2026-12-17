/* ==========================================================================================================
   45_feed_history.sql      Run ONCE in SSMS (administrator) on server 127.0.0.1,1433, database LoanShareDB. Safe to re-run. SQL Server 2008 R2.
   Run AFTER 44_share_excel_feed.sql and 42_history_capture.sql.

   WHAT IT DOES
     dbo.ShareExcelFeed keeps ONE row per share (the latest figures + the date and time of the latest upload). This script makes sure that the rows it had BEFORE
     every upload are never lost: a history trigger copies every INSERT / UPDATE / DELETE of ShareExcelFeed (old row + new row, as XML) into
     LoanShareDB.dbo.PortalDataHistory, exactly like the other portal tables, plus one starting snapshot of what the table holds today (Action = 'S').
     (42_history_capture.sql, re-run, does the same for the table: it now has ShareExcelFeed in its list.)

   The commands to read the history of the feed are in section 3 below (and in 43_history_queries.sql, and in the portal: tab "Data History").
   ========================================================================================================== */
USE LoanShareDB;
GO
IF OBJECT_ID(N'dbo.ShareExcelFeed', N'U') IS NULL OR OBJECT_ID(N'dbo.syn_PortalDataHistory', N'SN') IS NULL OR OBJECT_ID(N'LoanShareDB.dbo.PortalDataHistory', N'U') IS NULL
BEGIN
    RAISERROR('Run 44_share_excel_feed.sql, 41_history_database_LoanShareDB.sql and 42_history_capture.sql first (dbo.ShareExcelFeed or the history database / synonym is missing). Nothing was done.', 16, 1);
    SET NOEXEC ON;
END;
GO

/* ---------- 1) the history trigger of ShareExcelFeed ---------- */
IF OBJECT_ID(N'dbo.trg_Hist_ShareExcelFeed', N'TR') IS NOT NULL DROP TRIGGER dbo.trg_Hist_ShareExcelFeed;
GO
DECLARE @sql NVARCHAR(MAX), @colsI NVARCHAR(MAX), @colsD NVARCHAR(MAX);
-- every column gets its own name in the XML (i.Symbol AS Symbol ...); Password-like columns do not exist in this table
SET @colsI = N'i.Symbol AS Symbol,i.Name AS Name,i.Isin AS Isin,i.PClose AS PClose,i.Direction AS Direction,i.PctChng AS PctChng,i.PctYrChng AS PctYrChng,i.OpenPx AS OpenPx,i.HighPx AS HighPx,i.LowPx AS LowPx,i.Volume AS Volume,i.QuoteTime AS QuoteTime,i.SheetName AS SheetName,i.UploadedAt AS UploadedAt,i.FirstUploadedAt AS FirstUploadedAt,i.UploadedBy AS UploadedBy,i.UploadedByName AS UploadedByName,i.FileName AS FileName,i.UploadId AS UploadId';
SET @colsD = REPLACE(@colsI, N'i.', N'd.');
SET @sql = N'CREATE TRIGGER dbo.trg_Hist_ShareExcelFeed ON dbo.ShareExcelFeed AFTER INSERT, UPDATE, DELETE AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @e INT;
    IF NOT EXISTS (SELECT 1 FROM inserted) AND NOT EXISTS (SELECT 1 FROM deleted) RETURN;
    IF ISNULL(HAS_PERMS_BY_NAME(N~LoanShareDB.dbo.PortalDataHistory~, N~OBJECT~, N~INSERT~), 0) <> 1 RETURN;
    BEGIN TRY
        INSERT dbo.syn_PortalDataHistory (SourceDb, TableName, Action, RowKey, OldRow, NewRow, ActorHint)
        SELECT DB_NAME(), N~ShareExcelFeed~, CASE WHEN d.Symbol IS NULL THEN ~I~ WHEN i.Symbol IS NULL THEN ~D~ ELSE ~U~ END,
               COALESCE(i.Symbol, d.Symbol) + CHAR(124) + COALESCE(i.Name, d.Name) + CHAR(124) + COALESCE(i.Isin, d.Isin),
               CASE WHEN d.Symbol IS NULL THEN NULL ELSE (SELECT ' + @colsD + N' FOR XML RAW(~row~), TYPE) END,
               CASE WHEN i.Symbol IS NULL THEN NULL ELSE (SELECT ' + @colsI + N' FOR XML RAW(~row~), TYPE) END,
               LEFT(COALESCE(i.UploadedBy, d.UploadedBy), 60)
        FROM inserted i FULL OUTER JOIN deleted d ON i.Symbol = d.Symbol AND i.Name = d.Name AND i.Isin = d.Isin;
    END TRY
    BEGIN CATCH
        SET @e = ERROR_NUMBER();   -- history must never stop the portal: the upload itself goes through
    END CATCH
END';
SET @sql = REPLACE(@sql, N'~', N'''');
EXEC (@sql);
PRINT 'History trigger trg_Hist_ShareExcelFeed created.';
GO

/* ---------- 2) the starting snapshot: what the table holds today (written once) ---------- */
IF NOT EXISTS (SELECT 1 FROM dbo.syn_PortalDataHistory WHERE SourceDb = DB_NAME() AND TableName = N'ShareExcelFeed' AND Action = 'S')
   AND EXISTS (SELECT 1 FROM dbo.ShareExcelFeed)
    INSERT dbo.syn_PortalDataHistory (SourceDb, TableName, Action, RowKey, OldRow, NewRow, ActorHint)
    SELECT DB_NAME(), N'ShareExcelFeed', 'S', f.Symbol + CHAR(124) + f.Name + CHAR(124) + f.Isin, NULL,
           (SELECT f.Symbol AS Symbol, f.Name AS Name, f.Isin AS Isin, f.PClose AS PClose, f.Direction AS Direction, f.PctChng AS PctChng, f.PctYrChng AS PctYrChng, f.OpenPx AS OpenPx, f.HighPx AS HighPx, f.LowPx AS LowPx,
                   f.Volume AS Volume, f.QuoteTime AS QuoteTime, f.SheetName AS SheetName, f.UploadedAt AS UploadedAt, f.FirstUploadedAt AS FirstUploadedAt, f.UploadedBy AS UploadedBy, f.UploadedByName AS UploadedByName,
                   f.FileName AS FileName, f.UploadId AS UploadId FOR XML RAW(N'row'), TYPE),
           LEFT(f.UploadedBy, 60)
    FROM dbo.ShareExcelFeed f;
GO
SELECT COUNT(*) AS FeedHistoryRows, MAX(ChangedAt) AS LastChange FROM dbo.syn_PortalDataHistory WHERE SourceDb = DB_NAME() AND TableName = N'ShareExcelFeed';
GO

/* ==========================================================================================================
   3) COMMANDS TO LOOK AT THE HISTORY OF THE EXCEL FEED (read only; copy one at a time into a New Query)
   ========================================================================================================== */
/*
-- A) the feed table as it is NOW (one row per share, UploadedAt = date and time of its last upload)
SELECT Symbol, Name, Isin, PClose, Direction, PctChng, PctYrChng, OpenPx, HighPx, LowPx, Volume, QuoteTime, SheetName, UploadedAt, FirstUploadedAt, UploadedByName, FileName, UploadId
FROM LoanShareDB.dbo.ShareExcelFeed ORDER BY SheetName, Symbol;

-- B) every change of every feed row, newest first (I = first time the share came, U = a later upload changed it, S = starting snapshot)
SELECT HistId, ChangedAt, Action, RowKey, ActorHint,
       OldRow.value('(/row/@PClose)[1]', 'decimal(24,6)') AS OldPClose, NewRow.value('(/row/@PClose)[1]', 'decimal(24,6)') AS NewPClose,
       NewRow.value('(/row/@PctChng)[1]', 'decimal(24,6)') AS NewPctChng, NewRow.value('(/row/@UploadedAt)[1]', 'varchar(30)') AS UploadedAt
FROM LoanShareDB.dbo.PortalDataHistory WHERE TableName = 'ShareExcelFeed' ORDER BY HistId DESC;

-- C) the whole life of one share (by ISIN)
SELECT HistId, ChangedAt, Action, OldRow, NewRow FROM LoanShareDB.dbo.PortalDataHistory
WHERE TableName = 'ShareExcelFeed' AND RowKey LIKE '%INE742F01042%' ORDER BY HistId;

-- D) the Excel rows of every feed upload, with the price the portal worked out (LastPx = P Close x (1 + %Chng/100)); RowKind PRIMARY = used for prices, DISPLAY = the same share on the other sheet
SELECT UploadId, UploadedAt, SheetName, RowKind, Symbol, Name, Isin, PrevClose AS PClose, LastPx, NetChg, PctChng, PctYr, OpenPx, HighPx, LowPx, Volume, QuoteTime
FROM LoanShareDB.dbo.ShareUploadDataHistory WHERE SheetName IN ('NSE', 'BSE') AND Isin = 'INE742F01042' ORDER BY UploadId DESC, SheetName;

-- E) which uploads were feed files, and what they changed
SELECT B.UploadId, B.UploadedAt, B.UploadedByName, B.FileName, B.Status, B.RowsValid, B.EntriesRepriced, B.AccountsEvaluated, B.AccountsAction
FROM LoanShareDB.dbo.ShareUploadBatch B WHERE EXISTS (SELECT 1 FROM LoanShareDB.dbo.ShareMarketData D WHERE D.UploadId = B.UploadId AND D.SheetName IN ('NSE', 'BSE')) ORDER BY B.UploadId DESC;

-- F) every feed upload as the portal logged it (who, when, from which address) - also the uploads that only stored the feed
SELECT AuditId, CreatedAt, UsrCode1, Action, EntityKey, Details, IpAddress FROM LoanShareDB.dbo.SVAuditLog WHERE Action IN ('FEED_UPLOAD', 'PRICE_UPLOAD') ORDER BY AuditId DESC;
*/
GO
