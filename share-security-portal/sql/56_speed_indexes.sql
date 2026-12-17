/* ==========================================================================================================
   56_speed_indexes.sql     Run ONCE in SSMS (administrator) in the portal database (LoanShareDB).  Safe to re-run.   NOT run against your server from here.
   Indexes that make the lists, the price lookups and the session checks of the three portals faster.  They only ADD indexes (no data is touched);
   each one is created only when it does not exist yet.  On a small database every statement takes a second or two.
   ========================================================================================================== */
USE LoanShareDB;
GO
SET NOCOUNT ON;
-- every list / report reads the newest row of every share line
IF OBJECT_ID(N'dbo.SecurityMaster', N'U') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_SecurityMaster_Line' AND object_id = OBJECT_ID(N'dbo.SecurityMaster'))
    CREATE NONCLUSTERED INDEX IX_SecurityMaster_Line ON dbo.SecurityMaster (BrCode, AcNo, SrNo, ShareCo, Sancdt DESC) INCLUDE (ShareUnit, ShareAmt, TotShareAmt, SancAmt, Status, MakerName, CheckerName);
-- the latest price of every company
IF OBJECT_ID(N'dbo.ShareMarketValue', N'U') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ShareMarketValue_Company' AND object_id = OBJECT_ID(N'dbo.ShareMarketValue'))
    CREATE NONCLUSTERED INDEX IX_ShareMarketValue_Company ON dbo.ShareMarketValue (SrNo, ShareUnit, ShareCo, Effdate DESC) INCLUDE (SharMktVal);
-- the rows (and the P Close column) of one upload
IF OBJECT_ID(N'dbo.ShareMarketData', N'U') IS NOT NULL AND COL_LENGTH(N'dbo.ShareMarketData', N'RowKind') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ShareMarketData_UploadKind' AND object_id = OBJECT_ID(N'dbo.ShareMarketData'))
    EXEC (N'CREATE NONCLUSTERED INDEX IX_ShareMarketData_UploadKind ON dbo.ShareMarketData (UploadId, RowKind) INCLUDE (Symbol, Isin, PrevClose)');
-- the latest active upload
IF OBJECT_ID(N'dbo.ShareUploadBatch', N'U') IS NOT NULL AND COL_LENGTH(N'dbo.ShareUploadBatch', N'Status') IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ShareUploadBatch_StatusAt' AND object_id = OBJECT_ID(N'dbo.ShareUploadBatch'))
    EXEC (N'CREATE NONCLUSTERED INDEX IX_ShareUploadBatch_StatusAt ON dbo.ShareUploadBatch (Status, UploadedAt DESC) INCLUDE (UploadId)');
GO
SELECT i.name AS IndexName, OBJECT_NAME(i.object_id) AS TableName FROM sys.indexes i
WHERE i.name IN (N'IX_SecurityMaster_Line', N'IX_ShareMarketValue_Company', N'IX_ShareMarketData_UploadKind', N'IX_ShareUploadBatch_StatusAt') ORDER BY i.name;
GO
