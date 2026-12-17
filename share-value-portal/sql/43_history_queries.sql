/* ==========================================================================================================
   43_history_queries.sql     Commands to LOOK at the history (read only). SSMS, server 127.0.0.1,1433, any database - the names already contain LoanShareDB.
   The same commands, with Copy buttons, are in the Share Value portal: tab "Data History".
   Action letters in PortalDataHistory:  I = inserted   U = updated   D = deleted   S = starting snapshot (what the table held when history was switched on)
   ========================================================================================================== */

-- 0) is everything switched on?  (4 tables, triggers active, rows arriving)
SELECT (SELECT COUNT(*) FROM LoanShareDB.dbo.ShareUploadHistory) AS UploadEvents, (SELECT COUNT(*) FROM LoanShareDB.dbo.ShareUploadDataHistory) AS ExcelRows,
       (SELECT COUNT(*) FROM LoanShareDB.dbo.ShareCompanyMasterHistory) AS CompanyMasterRows, (SELECT COUNT(*) FROM LoanShareDB.dbo.PortalDataHistory) AS DataChanges,
       (SELECT COUNT(*) FROM LoanShareDB.sys.triggers WHERE name LIKE N'trg[_]Hist[_]%') AS HistoryTriggers;

-- 1) every upload ever made (UPLOADED, and DELETED events with the reason)
SELECT HistId, UploadId, Event, EventAt, UploadedByName, FileName, RowsInFile, RowsPrimary AS Nifty500Rows, RowsDisplay AS Bse500Rows, CompaniesAdded, CompaniesDelisted, EntriesRepriced, Reason
FROM LoanShareDB.dbo.ShareUploadHistory ORDER BY HistId DESC;

-- 2) one company over all uploads, by ISIN: Symbol, Name, ISIN, Previous Close of the ShareCompany table after each upload
SELECT UploadId, UploadedAt, Symbol, Name, Isin, PreviousClose, LastPrice, ListingStatus
FROM LoanShareDB.dbo.ShareCompanyMasterHistory WHERE Isin = 'INE423A01024' ORDER BY UploadId DESC;

-- 3) the same company in the Excel rows of every upload (NIFTY 500 = PRIMARY, BSE 500 = DISPLAY)
SELECT UploadId, SheetName, RowKind, Symbol, Name, Isin, PrevClose, LastPx, PctChng, Volume
FROM LoanShareDB.dbo.ShareUploadDataHistory WHERE Isin = 'INE423A01024' ORDER BY UploadId DESC, SheetName;

-- 4) everything one upload contained
SELECT SheetName, RowKind, Symbol, Name, Isin, PrevClose, LastPx, NetChg, PctChng, Volume, MktCap, CapType
FROM LoanShareDB.dbo.ShareUploadDataHistory WHERE UploadId = 1 ORDER BY SheetName, Symbol;

-- 5) how the Previous Close of every company moved between two uploads
SELECT A.Isin, A.Name, B.PreviousClose AS OldPrevClose, A.PreviousClose AS NewPrevClose, A.PreviousClose - B.PreviousClose AS Diff
FROM LoanShareDB.dbo.ShareCompanyMasterHistory A JOIN LoanShareDB.dbo.ShareCompanyMasterHistory B ON B.Isin = A.Isin
WHERE A.UploadId = 2 AND B.UploadId = 1 ORDER BY ABS(A.PreviousClose - B.PreviousClose) DESC;

-- 6) every change of any other table (change the table name: SecurityMaster, UserMaster, ShareCompany, ShareMarketValue, ShareUploadBatch, DelistedShareReview, ...)
SELECT HistId, ChangedAt, TableName, Action, RowKey, ActorHint, OldRow, NewRow
FROM LoanShareDB.dbo.PortalDataHistory WHERE TableName = 'SecurityMaster' ORDER BY HistId DESC;

-- 7) the whole life of one row by its key (the key is the primary key values joined by |)
SELECT HistId, ChangedAt, Action, RowKey, OldRow, NewRow
FROM LoanShareDB.dbo.PortalDataHistory WHERE TableName = 'ShareCompany' AND RowKey LIKE '%INE423A01024%' ORDER BY HistId;

-- 8) everything that happened to the data on one day
SELECT HistId, ChangedAt, TableName, Action, RowKey, ActorHint
FROM LoanShareDB.dbo.PortalDataHistory WHERE ChangedAt >= '2026-12-02' AND ChangedAt < '2026-12-03' ORDER BY HistId;

-- 9) which table changed how often
SELECT TableName, COUNT(*) AS Changes, MAX(ChangedAt) AS LastChange FROM LoanShareDB.dbo.PortalDataHistory GROUP BY TableName ORDER BY TableName;

-- 10) read values out of the stored row (XML attributes are the column names)
SELECT HistId, ChangedAt, NewRow.value('(/row/@ShareUnit)[1]', 'int') AS ShareUnit, NewRow.value('(/row/@ShareAmt)[1]', 'decimal(19,4)') AS ShareAmt
FROM LoanShareDB.dbo.PortalDataHistory WHERE TableName = 'SecurityMaster' AND NewRow IS NOT NULL ORDER BY HistId DESC;

-- 11) find any value anywhere in the old / new rows (e.g. an ISIN or a customer account)
SELECT TOP 200 HistId, ChangedAt, TableName, Action, RowKey FROM LoanShareDB.dbo.PortalDataHistory
WHERE CAST(NewRow AS NVARCHAR(MAX)) LIKE '%INE423A01024%' OR CAST(OldRow AS NVARCHAR(MAX)) LIKE '%INE423A01024%' ORDER BY HistId DESC;

-- 12) the company master as it is NOW (ISIN is the lookup key)
SELECT RTRIM(Symbol) AS Symbol, RTRIM(Name) AS Name, Isin, PreviousClose, LastPrice, ListingStatus, MasterUploadId, MasterUpdatedAt FROM LoanShareDB.dbo.ShareCompany ORDER BY Name;

/* ==========================================================================================================
   HISTORY OF EVERYTHING DONE IN THE PORTALS (added 3 Dec 2026). The portal activity logs hold times in UTC; DATEADD(MINUTE, 330, ...) turns them into India time.
   Market Watch only READS the database, so it has nothing to record.
   ========================================================================================================== */

-- 13) Everything the Share Value portal did, newest first (sign-ins, uploads, deletions, downloads, SQL runs, data-editor requests). CreatedAt is UTC: +5:30 = India time
SELECT AuditId, DATEADD(MINUTE, 330, CreatedAt) AS AtIST, UsrCode1, Action, EntityType, EntityKey, Details, IpAddress
FROM LoanShareDB.dbo.SVAuditLog
ORDER BY AuditId DESC;

-- 14) What one user did (change the user code) - or remove the WHERE for everybody
SELECT AuditId, DATEADD(MINUTE, 330, CreatedAt) AS AtIST, Action, EntityType, EntityKey, Details
FROM LoanShareDB.dbo.SVAuditLog
WHERE UsrCode1 = 'EMP0001'
ORDER BY AuditId DESC;

-- 15) Sign-ins, sign-outs and failed sign-ins
SELECT AuditId, DATEADD(MINUTE, 330, CreatedAt) AS AtIST, UsrCode1, Action, IpAddress, Details
FROM LoanShareDB.dbo.SVAuditLog
WHERE Action IN ('LOGIN', 'LOGOUT', 'LOGIN_FAILED', 'PASSWORD_CHANGED', 'PASSWORD_CHANGE_FAILED')
ORDER BY AuditId DESC;

-- 16) How many actions of each kind per day
SELECT CONVERT(varchar(10), DATEADD(MINUTE, 330, CreatedAt), 120) AS Day, Action, COUNT(*) AS Times
FROM LoanShareDB.dbo.SVAuditLog
GROUP BY CONVERT(varchar(10), DATEADD(MINUTE, 330, CreatedAt), 120), Action
ORDER BY Day DESC, Action;

-- 17) Everything the Share Security Entry portal did (entries added, edited, authorized, deleted; sign-ins)
SELECT AuditId, DATEADD(MINUTE, 330, CreatedAt) AS AtIST, UsrCode1, UsrBrCode, Action, EntityType, EntityKey, Details, IpAddress
FROM LoanShareDB.dbo.PortalAuditLog
ORDER BY AuditId DESC;

-- 18) Every change of a share entry: who, when, old and new values, remarks (both portals)
SELECT HistId, ActionAt, ActionByName, Action, BrCode, AcNo, SrNo, ShareCo, ShareUnit, ShareAmt, TotShareAmt, Remarks
FROM LoanShareDB.dbo.SecurityMasterHistory
ORDER BY HistId DESC;

-- 19) The Excel feed table as it is now (Symbol, Name, ISIN, P Close, >, %Chng, %Yr Chng, Open, High, Low, Volume, Time + date and time of the last upload)
SELECT Symbol, Name, Isin, PClose, Direction, PctChng, PctYrChng, OpenPx, HighPx, LowPx, Volume, QuoteTime, SheetName, UploadedAt, FirstUploadedAt, UploadedByName, FileName, UploadId
FROM LoanShareDB.dbo.ShareExcelFeed
ORDER BY SheetName, Symbol;

-- 20) History of the Excel feed: every change of every row (I = first time, U = changed by a later upload, S = starting snapshot)
SELECT HistId, ChangedAt, Action, RowKey, ActorHint,
       OldRow.value('(/row/@PClose)[1]', 'decimal(24,6)') AS OldPClose, NewRow.value('(/row/@PClose)[1]', 'decimal(24,6)') AS NewPClose,
       NewRow.value('(/row/@PctChng)[1]', 'decimal(24,6)') AS NewPctChng, NewRow.value('(/row/@UploadedAt)[1]', 'varchar(30)') AS UploadedAt
FROM LoanShareDB.dbo.PortalDataHistory
WHERE TableName = 'ShareExcelFeed'
ORDER BY HistId DESC;

-- 21) Price history of one company (every upload, also from the Excel feed)
SELECT Effdate, SharMktVal
FROM LoanShareDB.dbo.ShareMarketValue
WHERE SrNo = 0 AND ShareUnit = 0 AND ShareCo = 'ADANI PORTS AND SPECIAL ECONOMIC ZONE LTD'
ORDER BY Effdate DESC;

-- 22) LTV and margin of one account at every upload (change Br and Ac No)
SELECT S.UploadId, B.UploadedAt, S.SancAmt, S.OutstandingAmt, S.ShareValue, S.LtvPct, S.MarginPct, S.OsLtvPct, S.OsMarginPct, S.Status
FROM LoanShareDB.dbo.AccountMarginSnapshot S JOIN LoanShareDB.dbo.ShareUploadBatch B ON B.UploadId = S.UploadId
WHERE S.BrCode = 1 AND RTRIM(S.AcNo) LIKE '%00001234%'
ORDER BY S.UploadId DESC;

-- 23) Companies added / delisted / relisted / renamed by uploads
SELECT HistId, EventAt, UploadId, Event, Symbol, Name, Isin, LastPrice, Note
FROM LoanShareDB.dbo.ShareCompanyHistory
ORDER BY HistId DESC;

-- 24) Every upload with its original file (the bytes are not listed; download the original in the portal, tab Uploads & Archive)
SELECT B.UploadId, B.UploadedAt, B.UploadedByName, B.FileName, B.FileType, B.Status, B.DeletedAt, B.DeletedByName, B.DeleteReason, F.FileSizeBytes, F.FileHash
FROM LoanShareDB.dbo.ShareUploadBatch B LEFT JOIN LoanShareDB.dbo.ShareUploadFile F ON F.UploadId = B.UploadId
ORDER BY B.UploadId DESC;

-- 25) Every change made with the Data editor and every request for one (who asked, who authorized, reason)
SELECT ChangeId, ChangedAt, ChangedBy, TableName, Operation, RowKey, OldValues, NewValues, Reason FROM LoanShareDB.dbo.DbChangeLog ORDER BY ChangeId DESC;
SELECT RequestId, RequestedAt, RequestedBy, TableName, Operation, Statement, AffectedRows, Reason, Status, DecidedBy, DecisionNote FROM LoanShareDB.dbo.DbChangeRequest ORDER BY RequestId DESC;
