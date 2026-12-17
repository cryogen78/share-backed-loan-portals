/* ==========================================================================================================
   46_marketdata_uploaded_at.sql      Run ONCE in SSMS (administrator), server 127.0.0.1,1433, database LoanShareDB.  Safe to re-run (nothing is dropped).
   Written for SQL Server 2008 R2 (no TRY_CONVERT / IIF / CONCAT / THROW).  NOT run against your server from here - send me the Messages tab if anything fails.

   WHAT IT DOES
     The upload data (dbo.ShareMarketData = every row of every uploaded Excel file) gets a new column

         UploadedAt   DATETIME   -  the date and time the Excel file was uploaded in the Share Value portal (server clock)

     - every row of a file carries the upload time of that file (the same value as ShareUploadBatch.UploadedAt of its UploadId);
     - rows of uploads that were made BEFORE this script get the time of their upload filled in now (one UPDATE from ShareUploadBatch);
     - from now on the portal writes the column itself at every upload; no restart is needed (the portal looks for the column at each upload).
     The same date and time is already kept in the other places:  dbo.ShareExcelFeed.UploadedAt (one row per share, time of its LAST upload),
     LoanShareDB.dbo.ShareUploadDataHistory.UploadedAt (every row of every upload, history) and dbo.ShareUploadBatch.UploadedAt (the upload itself).

   READ IT BACK
       SELECT UploadId, UploadedAt, SheetName, Symbol, Isin, PrevClose, LastPx, PctChng, Volume FROM dbo.ShareMarketData ORDER BY UploadId DESC, SheetName, Symbol;
   ========================================================================================================== */
USE LoanShareDB;
GO

IF OBJECT_ID(N'dbo.ShareMarketData', N'U') IS NULL
    RAISERROR('dbo.ShareMarketData does not exist: run the earlier Share Value scripts (01, 20, 40) first.', 16, 1);
GO

IF OBJECT_ID(N'dbo.ShareMarketData', N'U') IS NOT NULL AND COL_LENGTH(N'dbo.ShareMarketData', N'UploadedAt') IS NULL
BEGIN
    ALTER TABLE dbo.ShareMarketData ADD UploadedAt DATETIME NULL;
    PRINT 'Column dbo.ShareMarketData.UploadedAt added.';
END
ELSE PRINT 'Column dbo.ShareMarketData.UploadedAt already exists (left as it is).';
GO

/* the ">" column of the Excel (+ up, - down, = unchanged) as its own column, so it can be read and filtered separately */
IF COL_LENGTH(N'dbo.ShareMarketData', N'Direction') IS NULL ALTER TABLE dbo.ShareMarketData ADD Direction VARCHAR(2) NULL;
GO
IF COL_LENGTH(N'dbo.ShareMarketData', N'Direction') IS NOT NULL
    EXEC (N'UPDATE dbo.ShareMarketData SET Direction = SUBSTRING(ExtraJson, CHARINDEX(N''"direction":"'', ExtraJson) + 13, 1)
            WHERE Direction IS NULL AND ExtraJson LIKE N''%"direction":"_"%''');
GO

/* rows of earlier uploads: the date and time of their upload.  Dynamic SQL, because the column was created in this same script. */
IF COL_LENGTH(N'dbo.ShareMarketData', N'UploadedAt') IS NOT NULL
BEGIN
    DECLARE @sql NVARCHAR(MAX);
    SET @sql = N'UPDATE D SET UploadedAt = B.UploadedAt FROM dbo.ShareMarketData D JOIN dbo.ShareUploadBatch B ON B.UploadId = D.UploadId WHERE D.UploadedAt IS NULL;
                 SELECT @@ROWCOUNT AS RowsFilled;';
    EXEC (@sql);
END
GO

IF COL_LENGTH(N'dbo.ShareMarketData', N'UploadedAt') IS NOT NULL
BEGIN
    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ShareMarketData_UploadedAt' AND object_id = OBJECT_ID(N'dbo.ShareMarketData'))
        EXEC (N'CREATE INDEX IX_ShareMarketData_UploadedAt ON dbo.ShareMarketData (UploadedAt)');
    EXEC (N'SELECT COUNT(*) AS Rows_total, SUM(CASE WHEN UploadedAt IS NULL THEN 1 ELSE 0 END) AS Rows_without_UploadedAt_expect_0 FROM dbo.ShareMarketData');
END
GO
