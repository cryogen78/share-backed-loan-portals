/* ==========================================================================================================
   42_history_capture.sql      Run ONCE in SSMS (administrator) on server 127.0.0.1,1433, database LoanShareDB. Safe to re-run. SQL Server 2008 R2.
   Run AFTER 40_isin_company_master.sql and 41_history_database_LoanShareDB.sql.

   Connects LoanShareDB to the history tables of LoanShareDB:
     1) synonyms  dbo.syn_<table>  ->  LoanShareDB.dbo.<table>   (so nothing breaks while LoanShareDB is unreachable; change the database name here if you rename it)
     2) usp_SV_ArchiveUploadToHistory   called by the Share Value portal in the upload transaction (and after a deletion): copies the upload header, EVERY row of EVERY sheet
                                        and the ShareCompany table (Symbol, Name, ISIN, Previous Close ...) into LoanShareDB
     3) usp_History_AttachTriggers      puts a history trigger on every portal table below: each INSERT / UPDATE / DELETE is copied (old row + new row as XML) into
                                        LoanShareDB.dbo.PortalDataHistory. It also writes ONE starting snapshot of the data that exists today (Action = 'S').
                                        Password columns, binary columns and session tokens are never copied.
        usp_History_DetachTriggers      removes the triggers again (the history already written stays).
   If LoanShareDB is offline or the login has no INSERT right there, the triggers skip silently (the portals keep working; history for that moment is not written).
   ========================================================================================================== */
USE LoanShareDB;
GO
IF DB_ID(N'LoanShareDB') IS NULL OR OBJECT_ID(N'LoanShareDB.dbo.PortalDataHistory', N'U') IS NULL OR OBJECT_ID(N'dbo.ShareMarketData', N'U') IS NULL OR COL_LENGTH(N'dbo.ShareMarketData', N'RowKind') IS NULL
BEGIN
    RAISERROR('Run 40_isin_company_master.sql and 41_history_database_LoanShareDB.sql first (LoanShareDB.dbo.PortalDataHistory or the new ShareMarketData columns are missing).', 16, 1);
    SET NOEXEC ON;
END;
GO

/* ---------- 1) synonyms ---------- */
IF OBJECT_ID(N'dbo.syn_ShareUploadHistory', N'SN') IS NOT NULL DROP SYNONYM dbo.syn_ShareUploadHistory;
IF OBJECT_ID(N'dbo.syn_ShareUploadDataHistory', N'SN') IS NOT NULL DROP SYNONYM dbo.syn_ShareUploadDataHistory;
IF OBJECT_ID(N'dbo.syn_ShareCompanyMasterHistory', N'SN') IS NOT NULL DROP SYNONYM dbo.syn_ShareCompanyMasterHistory;
IF OBJECT_ID(N'dbo.syn_PortalDataHistory', N'SN') IS NOT NULL DROP SYNONYM dbo.syn_PortalDataHistory;
GO
CREATE SYNONYM dbo.syn_ShareUploadHistory        FOR LoanShareDB.dbo.ShareUploadHistory;
CREATE SYNONYM dbo.syn_ShareUploadDataHistory    FOR LoanShareDB.dbo.ShareUploadDataHistory;
CREATE SYNONYM dbo.syn_ShareCompanyMasterHistory FOR LoanShareDB.dbo.ShareCompanyMasterHistory;
CREATE SYNONYM dbo.syn_PortalDataHistory         FOR LoanShareDB.dbo.PortalDataHistory;
GO

/* ---------- 2) the upload -> history ---------- */
IF OBJECT_ID(N'dbo.usp_SV_ArchiveUploadToHistory', N'P') IS NOT NULL DROP PROCEDURE dbo.usp_SV_ArchiveUploadToHistory;
GO
CREATE PROCEDURE dbo.usp_SV_ArchiveUploadToHistory
    @UploadId INT, @Event VARCHAR(10) = 'UPLOADED', @Reason NVARCHAR(300) = NULL, @By VARCHAR(30) = NULL, @ByName VARCHAR(100) = NULL
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @dataRows INT, @masterRows INT;
    SET @dataRows = 0; SET @masterRows = 0;
    IF ISNULL(HAS_PERMS_BY_NAME(N'LoanShareDB.dbo.ShareUploadDataHistory', N'OBJECT', N'INSERT'), 0) <> 1
       OR ISNULL(HAS_PERMS_BY_NAME(N'LoanShareDB.dbo.ShareUploadHistory', N'OBJECT', N'INSERT'), 0) <> 1
       OR ISNULL(HAS_PERMS_BY_NAME(N'LoanShareDB.dbo.ShareCompanyMasterHistory', N'OBJECT', N'INSERT'), 0) <> 1
    BEGIN
        SELECT CAST(0 AS BIT) AS Archived, N'LoanShareDB is not reachable or the portal login has no INSERT right on its history tables (run sql\41_history_database_LoanShareDB.sql)' AS Why, 0 AS DataRows, 0 AS MasterRows;
        RETURN;
    END;

    -- the upload header (an event: UPLOADED now, DELETED later)
    INSERT dbo.syn_ShareUploadHistory (UploadId, Event, UploadedAt, UploadedBy, UploadedByName, FileName, FileType, FileHash, FileSizeBytes, RowsInFile, RowsValid, RowsNoData, RowsDuplicate,
                                       RowsPrimary, RowsDisplay, CompaniesAdded, CompaniesDelisted, EntriesRepriced, AccountsEvaluated, AccountsAction, Reason, ByUser, ByName)
    SELECT B.UploadId, @Event, B.UploadedAt, B.UploadedBy, B.UploadedByName, B.FileName, B.FileType, B.FileHash, B.FileSizeBytes, B.RowsInFile, B.RowsValid, B.RowsNoData, B.RowsDuplicate,
           (SELECT COUNT(*) FROM dbo.ShareMarketData D WHERE D.UploadId = B.UploadId AND D.RowKind = 'PRIMARY'),
           (SELECT COUNT(*) FROM dbo.ShareMarketData D WHERE D.UploadId = B.UploadId AND D.RowKind IN ('DISPLAY', 'OTHER')),
           B.CompaniesAdded, B.CompaniesDelisted, B.EntriesRepriced, B.AccountsEvaluated, B.AccountsAction, @Reason, ISNULL(@By, B.UploadedBy), ISNULL(@ByName, B.UploadedByName)
    FROM dbo.ShareUploadBatch B WHERE B.UploadId = @UploadId;

    IF @Event = 'UPLOADED'
    BEGIN
        -- every row of every sheet, all columns
        INSERT dbo.syn_ShareUploadDataHistory (UploadId, UploadedAt, SheetName, RowKind, Symbol, Name, Isin, PrevClose, LastPx, NetChg, PctChng, Pct7d, Pct30d, PctYr, Cls30d, OpenPx, HighPx, LowPx,
                                               Volume, MktCap, CapType, Hi52, Hi52Date, Lo52, Lo52Date, DelivPct, Deliv1mPct, QuoteTime, ExtraJson, ShareCo)
        SELECT D.UploadId, B.UploadedAt, D.SheetName, D.RowKind, D.Symbol, D.ExcelName, D.Isin, D.PrevClose, D.LastPx, D.NetChg, D.PctChng, D.Pct7d, D.Pct30d, D.PctYr, D.Cls30d, D.OpenPx, D.HighPx, D.LowPx,
               D.Volume, D.MktCap, D.CapType, D.Hi52, D.Hi52Date, D.Lo52, D.Lo52Date, D.DelivPct, D.Deliv1mPct, D.QuoteTime, D.ExtraJson, D.ShareCo
        FROM dbo.ShareMarketData D JOIN dbo.ShareUploadBatch B ON B.UploadId = D.UploadId WHERE D.UploadId = @UploadId;
        SET @dataRows = @@ROWCOUNT;
        -- the ShareCompany table (Symbol, Name, ISIN, Previous Close ...) as it is after this upload
        INSERT dbo.syn_ShareCompanyMasterHistory (UploadId, UploadedAt, Symbol, Name, Isin, PreviousClose, LastPrice, ListingStatus)
        SELECT @UploadId, B.UploadedAt, RTRIM(C.Symbol), RTRIM(C.Name), C.Isin, C.PreviousClose, C.LastPrice, C.ListingStatus
        FROM dbo.ShareCompany C CROSS JOIN dbo.ShareUploadBatch B WHERE B.UploadId = @UploadId;
        SET @masterRows = @@ROWCOUNT;
    END;
    SELECT CAST(1 AS BIT) AS Archived, N'' AS Why, @dataRows AS DataRows, @masterRows AS MasterRows;
END
GO
GRANT EXECUTE ON dbo.usp_SV_ArchiveUploadToHistory TO portal_app;
GO

/* ---------- 3) history triggers on the other portal tables ---------- */
IF OBJECT_ID(N'dbo.usp_History_DetachTriggers', N'P') IS NOT NULL DROP PROCEDURE dbo.usp_History_DetachTriggers;
GO
CREATE PROCEDURE dbo.usp_History_DetachTriggers
AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @sql NVARCHAR(MAX);
    SET @sql = N'';
    SELECT @sql = @sql + N'DROP TRIGGER dbo.' + QUOTENAME(name) + N';' FROM sys.triggers WHERE name LIKE N'trg_Hist[_]%' AND parent_id <> 0;
    EXEC (@sql);
    SELECT N'history triggers removed' AS Result;
END
GO
IF OBJECT_ID(N'dbo.usp_History_AttachTriggers', N'P') IS NOT NULL DROP PROCEDURE dbo.usp_History_AttachTriggers;
GO
CREATE PROCEDURE dbo.usp_History_AttachTriggers @DoSnapshot BIT = 1
AS
BEGIN
    SET NOCOUNT ON;
    IF ISNULL(HAS_PERMS_BY_NAME(N'LoanShareDB.dbo.PortalDataHistory', N'OBJECT', N'INSERT'), 0) <> 1
    BEGIN RAISERROR('The current login has no INSERT right on LoanShareDB.dbo.PortalDataHistory. Run 41_history_database_LoanShareDB.sql as an administrator first.', 16, 1); RETURN; END;

    DECLARE @tables TABLE (T SYSNAME);
    INSERT @tables (T) VALUES (N'SecurityMaster'), (N'SecurityMasterHistory'), (N'UserMaster'), (N'BranchMaster'), (N'ShareCompany'), (N'ShareCompanyAlias'), (N'ShareCompanyHistory'),
        (N'ShareMarketValue'), (N'SecurityDeleteNotice'), (N'ShareUploadBatch'), (N'DelistedShareReview'), (N'AccountEventLog'), (N'DbChangeLog'), (N'DbChangeRequest'), (N'PortalAuditLog'), (N'SVAuditLog'), (N'ShareExcelFeed');
    -- NOT copied: PortalSession / SVSession (sign-in tokens), OutstandingCache (a cache), ShareUploadFile (the file itself, already kept), ShareMarketData (copied by usp_SV_ArchiveUploadToHistory),
    --             AccountMarginSnapshot / AccountMarginLine (permanent in LoanShareDB, never deleted)

    DECLARE @t SYSNAME, @oid INT, @tpl NVARCHAR(MAX), @sql NVARCHAR(MAX), @colsI NVARCHAR(MAX), @colsD NVARCHAR(MAX), @pkJoin NVARCHAR(MAX), @keyBoth NVARCHAR(MAX), @keyI NVARCHAR(MAX),
            @pk1 SYSNAME, @pkCount INT, @actor SYSNAME, @actorBoth NVARCHAR(MAX), @actorI NVARCHAR(MAX), @done INT, @snap INT;
    SET @done = 0; SET @snap = 0;
    DECLARE c CURSOR LOCAL FAST_FORWARD FOR SELECT T FROM @tables WHERE OBJECT_ID(N'dbo.' + T, N'U') IS NOT NULL;
    OPEN c; FETCH NEXT FROM c INTO @t;
    WHILE @@FETCH_STATUS = 0
    BEGIN
        SET @oid = OBJECT_ID(N'dbo.' + @t);
        -- columns copied: everything except binary / timestamp / text / xml columns and anything called *Password*
        SET @colsI = STUFF((SELECT N',i.' + QUOTENAME(col.name) + N' AS ' + QUOTENAME(col.name) FROM sys.columns col JOIN sys.types ty ON ty.user_type_id = col.user_type_id
                            WHERE col.object_id = @oid AND ty.name NOT IN (N'varbinary', N'binary', N'image', N'timestamp', N'text', N'ntext', N'xml') AND col.name NOT LIKE N'%Password%'
                            ORDER BY col.column_id FOR XML PATH(N''), TYPE).value(N'.', N'nvarchar(max)'), 1, 1, N'');
        SET @colsD = REPLACE(@colsI, N'i.', N'd.');
        -- primary key
        SET @pkCount = (SELECT COUNT(*) FROM sys.indexes ix JOIN sys.index_columns ic ON ic.object_id = ix.object_id AND ic.index_id = ix.index_id WHERE ix.object_id = @oid AND ix.is_primary_key = 1);
        SET @pk1 = (SELECT TOP 1 col.name FROM sys.indexes ix JOIN sys.index_columns ic ON ic.object_id = ix.object_id AND ic.index_id = ix.index_id JOIN sys.columns col ON col.object_id = ic.object_id AND col.column_id = ic.column_id
                    WHERE ix.object_id = @oid AND ix.is_primary_key = 1 ORDER BY ic.key_ordinal);
        SET @pkJoin = STUFF((SELECT N' AND i.' + QUOTENAME(col.name) + N' = d.' + QUOTENAME(col.name) FROM sys.indexes ix JOIN sys.index_columns ic ON ic.object_id = ix.object_id AND ic.index_id = ix.index_id
                             JOIN sys.columns col ON col.object_id = ic.object_id AND col.column_id = ic.column_id WHERE ix.object_id = @oid AND ix.is_primary_key = 1 ORDER BY ic.key_ordinal
                             FOR XML PATH(N''), TYPE).value(N'.', N'nvarchar(max)'), 1, 5, N'');
        SET @keyBoth = STUFF((SELECT N' + CHAR(124) + COALESCE(CONVERT(NVARCHAR(100), i.' + QUOTENAME(col.name) + N'), CONVERT(NVARCHAR(100), d.' + QUOTENAME(col.name) + N'))' FROM sys.indexes ix JOIN sys.index_columns ic ON ic.object_id = ix.object_id AND ic.index_id = ix.index_id
                              JOIN sys.columns col ON col.object_id = ic.object_id AND col.column_id = ic.column_id WHERE ix.object_id = @oid AND ix.is_primary_key = 1 ORDER BY ic.key_ordinal
                              FOR XML PATH(N''), TYPE).value(N'.', N'nvarchar(max)'), 1, 15, N'');
        SET @keyI = STUFF((SELECT N' + CHAR(124) + CONVERT(NVARCHAR(100), i.' + QUOTENAME(col.name) + N')' FROM sys.indexes ix JOIN sys.index_columns ic ON ic.object_id = ix.object_id AND ic.index_id = ix.index_id
                           JOIN sys.columns col ON col.object_id = ic.object_id AND col.column_id = ic.column_id WHERE ix.object_id = @oid AND ix.is_primary_key = 1 ORDER BY ic.key_ordinal
                           FOR XML PATH(N''), TYPE).value(N'.', N'nvarchar(max)'), 1, 15, N'');
        -- who: the first of these columns the table has
        SET @actor = (SELECT TOP 1 col.name FROM sys.columns col WHERE col.object_id = @oid AND col.name IN (N'ModifiedBy', N'UploadedBy', N'DecidedBy', N'ActionBy', N'RequestedBy', N'UsrCode1', N'CreatedBy') ORDER BY
                      CASE col.name WHEN N'ModifiedBy' THEN 1 WHEN N'UploadedBy' THEN 2 WHEN N'DecidedBy' THEN 3 WHEN N'ActionBy' THEN 4 WHEN N'RequestedBy' THEN 5 WHEN N'CreatedBy' THEN 6 ELSE 7 END);
        SET @actorBoth = CASE WHEN @actor IS NULL THEN N'NULL' ELSE N'LEFT(COALESCE(CONVERT(NVARCHAR(60), i.' + QUOTENAME(@actor) + N'), CONVERT(NVARCHAR(60), d.' + QUOTENAME(@actor) + N')), 60)' END;
        SET @actorI = CASE WHEN @actor IS NULL THEN N'NULL' ELSE N'LEFT(CONVERT(NVARCHAR(60), i.' + QUOTENAME(@actor) + N'), 60)' END;

        IF OBJECT_ID(N'dbo.trg_Hist_' + @t, N'TR') IS NOT NULL EXEC (N'DROP TRIGGER dbo.' + N'trg_Hist_' + @t);

        -- ~ stands for a single quote in the templates below
        IF @pkCount > 0
            SET @tpl = N'CREATE TRIGGER dbo.trg_Hist_<T> ON dbo.<T> AFTER INSERT, UPDATE, DELETE AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @e INT;
    IF NOT EXISTS (SELECT 1 FROM inserted) AND NOT EXISTS (SELECT 1 FROM deleted) RETURN;
    IF ISNULL(HAS_PERMS_BY_NAME(N~LoanShareDB.dbo.PortalDataHistory~, N~OBJECT~, N~INSERT~), 0) <> 1 RETURN;
    BEGIN TRY
        INSERT dbo.syn_PortalDataHistory (SourceDb, TableName, Action, RowKey, OldRow, NewRow, ActorHint)
        SELECT DB_NAME(), N~<T>~, CASE WHEN d.<PK1> IS NULL THEN ~I~ WHEN i.<PK1> IS NULL THEN ~D~ ELSE ~U~ END, <KEYBOTH>,
               CASE WHEN d.<PK1> IS NULL THEN NULL ELSE (SELECT <COLSD> FOR XML RAW(~row~), TYPE) END,
               CASE WHEN i.<PK1> IS NULL THEN NULL ELSE (SELECT <COLSI> FOR XML RAW(~row~), TYPE) END,
               <ACTORBOTH>
        FROM inserted i FULL OUTER JOIN deleted d ON <PKJOIN>;
    END TRY
    BEGIN CATCH
        SET @e = ERROR_NUMBER();   -- history must never stop the portal: the change itself goes through
    END CATCH
END';
        ELSE
            SET @tpl = N'CREATE TRIGGER dbo.trg_Hist_<T> ON dbo.<T> AFTER INSERT, UPDATE, DELETE AS
BEGIN
    SET NOCOUNT ON;
    DECLARE @e INT;
    IF NOT EXISTS (SELECT 1 FROM inserted) AND NOT EXISTS (SELECT 1 FROM deleted) RETURN;
    IF ISNULL(HAS_PERMS_BY_NAME(N~LoanShareDB.dbo.PortalDataHistory~, N~OBJECT~, N~INSERT~), 0) <> 1 RETURN;
    BEGIN TRY
        INSERT dbo.syn_PortalDataHistory (SourceDb, TableName, Action, RowKey, OldRow, NewRow, ActorHint)
        SELECT DB_NAME(), N~<T>~, ~I~, NULL, NULL, (SELECT <COLSI> FOR XML RAW(~row~), TYPE), <ACTORI> FROM inserted i;
        INSERT dbo.syn_PortalDataHistory (SourceDb, TableName, Action, RowKey, OldRow, NewRow, ActorHint)
        SELECT DB_NAME(), N~<T>~, ~D~, NULL, (SELECT <COLSD> FOR XML RAW(~row~), TYPE), NULL, <ACTORD> FROM deleted d;
    END TRY
    BEGIN CATCH
        SET @e = ERROR_NUMBER();
    END CATCH
END';
        SET @sql = REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(REPLACE(@tpl, N'<COLSD>', @colsD), N'<COLSI>', @colsI), N'<KEYBOTH>', ISNULL(@keyBoth, N'NULL')), N'<ACTORBOTH>', @actorBoth),
                    N'<ACTORI>', @actorI), N'<ACTORD>', REPLACE(@actorI, N'i.', N'd.')), N'<PKJOIN>', ISNULL(@pkJoin, N'1=1')), N'<PK1>', ISNULL(QUOTENAME(@pk1), N'x')), N'<T>', @t);
        SET @sql = REPLACE(@sql, N'~', N'''');
        EXEC (@sql);
        SET @done = @done + 1;

        -- the starting snapshot: what the table holds today (only once per table)
        IF @DoSnapshot = 1 AND NOT EXISTS (SELECT 1 FROM dbo.syn_PortalDataHistory WHERE SourceDb = DB_NAME() AND TableName = @t AND Action = 'S')
        BEGIN
            SET @sql = N'INSERT dbo.syn_PortalDataHistory (SourceDb, TableName, Action, RowKey, OldRow, NewRow, ActorHint)
                         SELECT DB_NAME(), N' + QUOTENAME(@t, N'''') + N', ''S'', ' + ISNULL(@keyI, N'NULL') + N', NULL, (SELECT ' + @colsI + N' FOR XML RAW(''row''), TYPE), ' + @actorI + N' FROM dbo.' + QUOTENAME(@t) + N' i';
            EXEC (@sql);
            SET @snap = @snap + 1;
        END;
        FETCH NEXT FROM c INTO @t;
    END;
    CLOSE c; DEALLOCATE c;
    SELECT @done AS TriggersCreated, @snap AS TablesSnapshotted;
END
GO
SET NOEXEC OFF;
GO

/* ---------- 4) permissions + switch everything on ---------- */
GRANT SELECT, INSERT ON dbo.syn_ShareUploadHistory TO portal_app;
GRANT SELECT, INSERT ON dbo.syn_ShareUploadDataHistory TO portal_app;
GRANT SELECT, INSERT ON dbo.syn_ShareCompanyMasterHistory TO portal_app;
GRANT SELECT, INSERT ON dbo.syn_PortalDataHistory TO portal_app;
GO
EXEC dbo.usp_History_AttachTriggers @DoSnapshot = 1;
GO
SELECT TableName, COUNT(*) AS StartingSnapshotRows FROM dbo.syn_PortalDataHistory WHERE SourceDb = DB_NAME() AND Action = 'S' GROUP BY TableName ORDER BY TableName;
GO
