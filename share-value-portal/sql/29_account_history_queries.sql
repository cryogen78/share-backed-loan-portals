/* ==========================================================================================================
   29_account_history_queries.sql     HOW TO SEARCH THE HISTORY OF ANY ACCOUNT.   (27-11-2026)
   Open SSMS -> connect to 127.0.0.1,1433 -> Options >> Connect to database: LoanShareDB -> New Query -> change the three values below -> select ONE block -> F5.
   The same commands, already filled in for the account on screen, are in the portals (button "History" -> pop-up window -> "SQL commands").
   ========================================================================================================== */
USE LoanShareDB;
GO
DECLARE @Br  INT         = 99;          -- branch code (2 digits)
DECLARE @Prd VARCHAR(8)  = '028';       -- product code (3 or 4 digits)
DECLARE @Ac  VARCHAR(5)  = '00001';     -- the 5-digit account number
DECLARE @AcNo CHAR(32)   = LEFT(@Prd + '        ', 8) + REPLICATE('0', 11) + RIGHT('00000' + @Ac, 5) + REPLICATE('0', 8);   -- = CoreAccount.PrdAcctId

/* 1) THE ACCOUNT HISTORY: every change, who, when, and the LTV % / Margin % at that moment (sanction, outstanding, exposure = the higher of the two) */
SELECT EventId, EventAt, EventType, ActionByName, ActionBy, SrNo, ShareCo, Detail, ShareValue, SancAmt, OutstandingAmt, ExposureAmt, ExposureBasis,
       LtvSancPct, MarginSancPct, LtvOsPct, MarginOsPct, LtvExpPct, MarginExpPct, UnauthLines, AcStatus
FROM dbo.AccountEventLog WHERE BrCode = @Br AND AcNo = @AcNo ORDER BY EventId DESC;

/* 2) EVERY EXCEL PRICE UPLOAD that touched the account: LTV % / Margin % on sanction, outstanding and exposure after that upload */
SELECT S.UploadId, B.UploadedAt, B.UploadedByName, B.FileName, S.SancAmt, S.OutstandingAmt, S.ExposureAmt, S.ExposureBasis, S.ShareValue,
       S.LtvPct, S.MarginPct, S.OsLtvPct, S.OsMarginPct, S.ExpLtvPct, S.ExpMarginPct, S.UnauthLines, S.Status
FROM dbo.AccountMarginSnapshot S JOIN dbo.ShareUploadBatch B ON B.UploadId = S.UploadId
WHERE S.BrCode = @Br AND S.AcNo = @AcNo ORDER BY S.UploadId DESC;

/* 3) EVERY CHANGE OF EVERY SHARE ENTRY (old and new units / price, who, when) */
SELECT HistId, ActionAt, ActionByName, ActionBy, Action, SrNo, RTRIM(ShareCo) AS ShareCo, ShareUnit, ShareAmt AS PricePerShare, TotShareAmt,
       OldShareUnit, OldShareAmt AS OldPricePerShare, Remarks
FROM dbo.SecurityMasterHistory WHERE BrCode = @Br AND AcNo = @AcNo ORDER BY HistId DESC;

/* 4) WHO MADE AND WHO AUTHORISED EACH ENTRY now on file (Status 0 = still NOT authorised, 1 = authorised) */
SELECT SrNo, RTRIM(ShareCo) AS ShareCo, ShareUnit, ShareAmt AS PricePerShare, TotShareAmt, Sancdt, MakerName, MakerDate, CheckerName, CheckerDate, Status
FROM dbo.SecurityMaster WHERE BrCode = @Br AND AcNo = @AcNo ORDER BY SrNo, Sancdt DESC;

/* 5) CHANGES MADE WITH THE DATA EDITOR on this account's entries */
SELECT ChangeId, ChangedAt, ChangedByName, TableName, Operation, RowKey, OldValues, NewValues, Reason
FROM dbo.DbChangeLog WHERE TableName = 'SecurityMaster' AND RowKey LIKE '%' + RTRIM(@AcNo) + '%' ORDER BY ChangeId DESC;

/* 6) ALL ACCOUNTS: the latest 200 history lines of one branch, or search by person / date / type */
SELECT TOP 200 EventId, EventAt, EventType, ActionByName, BrCode, RTRIM(AcNo) AS AcNo, SrNo, ShareCo, Detail, LtvExpPct, MarginExpPct
FROM dbo.AccountEventLog WHERE BrCode = @Br                       -- AND ActionBy = 'EMP0001'  AND EventType = 'AUTHORIZED'  AND EventAt >= '2026-11-01'
ORDER BY EventId DESC;
GO
