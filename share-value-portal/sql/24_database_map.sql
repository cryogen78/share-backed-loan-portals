/* ==========================================================================================================
   24_database_map.sql    WHERE THE DATA OF BOTH PORTALS IS SAVED  -  all of it is in ONE database:
        server 127.0.0.1,1433   database LoanShareDB   schema dbo
   Run any of the queries below in SSMS to see the data. (The same list is in the Share Value portal: tab "Database".)
   ========================================================================================================== */
USE LoanShareDB;
GO
-- A) every table / view the two portals use, with row counts
SELECT x.Portal, x.ObjectName, x.WhatItHolds, ISNULL(c.RowsNow, 0) AS RowsNow
FROM (
  SELECT 'Both'  AS Portal, 'UserMaster' AS ObjectName, 'Users, branch, password hash (same sign-in for both portals)' AS WhatItHolds UNION ALL
  SELECT 'Both', 'BranchMaster', 'Branch codes' UNION ALL
  SELECT 'Both', 'SecurityMaster', 'Share security entries: one row per valuation (Br, Ac No, Sr, Share Co, units, price per share, total, maker, checker, status)' UNION ALL
  SELECT 'Both', 'SecurityMasterHistory', 'Append-only trail of every add / edit / revalue / authorize / delete of an entry: who, when, old and new values' UNION ALL
  SELECT 'Both', 'ShareCompany', 'List of share companies: listed or delisted, last price, when added / delisted' UNION ALL
  SELECT 'Both', 'ShareCompanyHistory', 'Companies added / delisted / relisted by each upload' UNION ALL
  SELECT 'Both', 'ShareCompanyAlias', 'Older Share Co spellings mapped to the company they mean' UNION ALL
  SELECT 'Both', 'ShareMarketValue', 'Price of every company after every upload (SrNo = 0, ShareUnit = 0, Effdate = upload date and time). Old rows are never changed' UNION ALL
  SELECT 'Both', 'DelistedShareReview', 'Checker decisions about entries whose share was delisted' UNION ALL
  SELECT 'Both', 'BalanceFetchingData / vw_SV_Outstanding', 'Outstanding loan balance per account (source of "on Outstanding" calculations)' UNION ALL
  SELECT 'Both', 'CoreAccount / CoreSanction', 'Core banking: account master and sanction limits (read only)' UNION ALL
  SELECT 'Entry', 'PortalSession / PortalAuditLog', 'Entry portal sign-in sessions and activity log' UNION ALL
  SELECT 'Value', 'SVSession / SVAuditLog', 'Value portal sign-in sessions and activity log' UNION ALL
  SELECT 'Value', 'ShareUploadBatch', 'One row per uploaded Excel / CSV: who, when, counts, status ACTIVE or DELETED (deleted ones stay as the archive)' UNION ALL
  SELECT 'Value', 'ShareUploadFile', 'The original uploaded file itself (bytes) for audit' UNION ALL
  SELECT 'Value', 'ShareMarketData', 'Every row and column of every uploaded file (Symbol, Name, Last, %Chng, Volume, 52w ...)' UNION ALL
  SELECT 'Value', 'AccountMarginSnapshot', 'LTV and Margin of every account at every upload, on sanction and on outstanding' UNION ALL
  SELECT 'Value', 'AccountMarginLine', 'The same per share line: price used, value, LTV, margin' UNION ALL
  SELECT 'Both', 'vw_SecurityCurrentValue', 'View: current value of every share entry'
) x
OUTER APPLY (SELECT SUM(p.rows) AS RowsNow FROM sys.partitions p JOIN sys.tables t ON t.object_id = p.object_id
             WHERE p.index_id IN (0, 1) AND t.name = x.ObjectName) c
ORDER BY x.Portal, x.ObjectName;
GO
-- B) the queries used most for audit
-- uploads and the archive (deleted uploads stay here):
SELECT UploadId, UploadedAt, UploadedByName, FileName, FileType, Status, DeletedAt, DeletedByName, DeleteReason, RowsValid, RowsLinked, CompaniesAdded, CompaniesDelisted, EntriesRepriced, AccountsAction FROM dbo.ShareUploadBatch ORDER BY UploadId DESC;
-- the latest price of every company:
SELECT RTRIM(C.Name) AS Company, C.ListingStatus, C.LastPrice, C.LastPriceAt FROM dbo.ShareCompany C ORDER BY C.Name;
-- price history of one company:
SELECT Effdate, SharMktVal FROM dbo.ShareMarketValue WHERE SrNo = 0 AND ShareUnit = 0 AND ShareCo = 'ADANI ENTERPRISES LTD' ORDER BY Effdate DESC;
-- every share entry with its current value:
SELECT * FROM dbo.vw_SecurityCurrentValue ORDER BY BrCode, AcNo, SrNo;
-- the full trail of one account (who did what, when):
SELECT HistId, ActionAt, ActionByName, Action, SrNo, ShareCo, ShareUnit, ShareAmt, TotShareAmt, OldShareUnit, OldShareAmt, Remarks FROM dbo.SecurityMasterHistory WHERE BrCode = 2 AND AcNo LIKE '028%' ORDER BY HistId DESC;
-- LTV / Margin of an account at every upload:
SELECT S.UploadId, B.UploadedAt, S.SancAmt, S.OutstandingAmt, S.ShareValue, S.LtvPct, S.MarginPct, S.OsLtvPct, S.OsMarginPct, S.Status FROM dbo.AccountMarginSnapshot S JOIN dbo.ShareUploadBatch B ON B.UploadId = S.UploadId WHERE S.BrCode = 2 ORDER BY S.AcNo, S.UploadId DESC;
-- delisted shares held in entries and the checker decision:
SELECT * FROM dbo.ShareCompany WHERE ListingStatus = 'DELISTED';
SELECT * FROM dbo.DelistedShareReview ORDER BY ReviewId DESC;
-- company changes caused by uploads:
SELECT * FROM dbo.ShareCompanyHistory ORDER BY HistId DESC;
GO
