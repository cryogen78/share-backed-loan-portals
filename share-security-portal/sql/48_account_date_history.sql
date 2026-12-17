/* ==========================================================================================================
   48_account_date_history.sql      Run ONCE in SSMS (administrator), database LoanShareDB on server 127.0.0.1,1433.  Safe to re-run.  Needs SQL Server 2012 or later (LAG) - the server is SQL Server 2019.
   NOT run against your server from here.

   NOTHING IS OVERWRITTEN BY AN UPLOAD.  Every Excel upload adds rows; the earlier rows stay in these permanent tables (they are the "other tables" that keep the previous data):
        dbo.ShareExcelFeed / dbo.ShareMarketData          the rows of every uploaded file (with the date and time of the upload; ShareMarketData per upload)
        dbo.ShareMarketValue                              the price of every company at every upload date (Effdate)
        dbo.AccountMarginSnapshot / dbo.AccountMarginLine one row per ACCOUNT and per SHARE LINE at every upload: price used, value, LTV %, Margin %, exposure
        dbo.SecurityMaster / dbo.SecurityMasterHistory    every entry and every new valuation, with who / when
        dbo.ShareUploadDataHistory, dbo.PortalDataHistory the history copies (41 / 42)
   THIS SCRIPT adds the VIEWS that read them as a date history, and one procedure for "since the last entry up to today":

     dbo.vw_AccountDateHistory       one row per account per upload date: Sanction, Outstanding, Share Value, LTV, Margin, Exposure LTV / Margin and the CHANGE since the previous upload date
     dbo.vw_AccountShareDateHistory  one row per account per share per upload date: price, price change (Rs and %), value, LTV, Margin of the line and the change since the previous date
     dbo.usp_AccountHistorySince     @BrCode, @AcNo, @From (NULL = the date of the account's last entry): both of the above from that date to today
   ========================================================================================================== */
-- GUARD: this script uses LAG / CREATE OR ALTER (SQL Server 2012 or later). It stops by itself on an older server (version 10.50 = SQL Server 2008 R2).
IF ISNULL(CAST(SERVERPROPERTY('ProductMajorVersion') AS int), 0) < 12
BEGIN
    DECLARE @gv nvarchar(50) = CAST(SERVERPROPERTY('ProductVersion') AS nvarchar(50)), @gs nvarchar(128) = CAST(@@SERVERNAME AS nvarchar(128));
    RAISERROR('This window is connected to %s (SQL Server version %s), which is older than SQL Server 2012: the date-history views need LAG / CREATE OR ALTER. Connect to 127.0.0.1,1433 (SQL Server 2019) and run this script there. NOTHING was executed.', 16, 1, @gs, @gv);
    SET NOEXEC ON;   -- everything below is skipped (close this window, or run SET NOEXEC OFF)
END
GO
USE LoanShareDB;
GO
CREATE OR ALTER VIEW dbo.vw_AccountDateHistory
AS
SELECT S.BrCode, RTRIM(S.AcNo) AS AcNo, S.CustName, S.UploadId, B.UploadedAt, B.FileName, B.UploadedByName, B.Status AS UploadStatus,
       S.SancAmt, S.OutstandingAmt, S.ExposureAmt, S.ShareValue, S.LtvPct, S.MarginPct, S.ExpLtvPct, S.ExpMarginPct, S.Shortfall, S.ExpShortfall, S.Status AS MarginStatus, S.LinesTotal, S.LinesPriced,
       S.ShareValue   - LAG(S.ShareValue)   OVER (PARTITION BY S.BrCode, S.AcNo ORDER BY B.UploadedAt, S.UploadId) AS ShareValueChange,
       S.LtvPct       - LAG(S.LtvPct)       OVER (PARTITION BY S.BrCode, S.AcNo ORDER BY B.UploadedAt, S.UploadId) AS LtvChange,
       S.MarginPct    - LAG(S.MarginPct)    OVER (PARTITION BY S.BrCode, S.AcNo ORDER BY B.UploadedAt, S.UploadId) AS MarginChange,
       S.ExpLtvPct    - LAG(S.ExpLtvPct)    OVER (PARTITION BY S.BrCode, S.AcNo ORDER BY B.UploadedAt, S.UploadId) AS ExpLtvChange,
       S.ExpMarginPct - LAG(S.ExpMarginPct) OVER (PARTITION BY S.BrCode, S.AcNo ORDER BY B.UploadedAt, S.UploadId) AS ExpMarginChange
FROM dbo.AccountMarginSnapshot S
JOIN dbo.ShareUploadBatch B ON B.UploadId = S.UploadId;
GO
CREATE OR ALTER VIEW dbo.vw_AccountShareDateHistory
AS
SELECT L.BrCode, RTRIM(L.AcNo) AS AcNo, L.SrNo, RTRIM(L.ShareCo) AS ShareCo, L.UploadId, B.UploadedAt, B.FileName, B.Status AS UploadStatus,
       L.ShareUnit, L.EntryRate, L.AuthStatus, L.PriceUsed, L.PriceEffdate, L.MarketValue, L.LtvPct, L.MarginPct, L.LineStatus,
       L.PriceUsed - LAG(L.PriceUsed) OVER (PARTITION BY L.BrCode, L.AcNo, L.SrNo, L.ShareCo ORDER BY B.UploadedAt, L.UploadId) AS PriceChange,
       CASE WHEN LAG(L.PriceUsed) OVER (PARTITION BY L.BrCode, L.AcNo, L.SrNo, L.ShareCo ORDER BY B.UploadedAt, L.UploadId) > 0
            THEN (L.PriceUsed / LAG(L.PriceUsed) OVER (PARTITION BY L.BrCode, L.AcNo, L.SrNo, L.ShareCo ORDER BY B.UploadedAt, L.UploadId) - 1) * 100 END AS PriceChangePct,
       L.MarketValue - LAG(L.MarketValue) OVER (PARTITION BY L.BrCode, L.AcNo, L.SrNo, L.ShareCo ORDER BY B.UploadedAt, L.UploadId) AS ValueChange,
       L.LtvPct      - LAG(L.LtvPct)      OVER (PARTITION BY L.BrCode, L.AcNo, L.SrNo, L.ShareCo ORDER BY B.UploadedAt, L.UploadId) AS LtvChange,
       L.MarginPct   - LAG(L.MarginPct)   OVER (PARTITION BY L.BrCode, L.AcNo, L.SrNo, L.ShareCo ORDER BY B.UploadedAt, L.UploadId) AS MarginChange
FROM dbo.AccountMarginLine L
JOIN dbo.ShareUploadBatch B ON B.UploadId = L.UploadId;
GO
CREATE OR ALTER PROCEDURE dbo.usp_AccountHistorySince
    @BrCode INT, @AcNo CHAR(32), @From DATETIME = NULL
AS
BEGIN
    SET NOCOUNT ON;
    IF @From IS NULL SELECT @From = MAX(Sancdt) FROM dbo.SecurityMaster WHERE BrCode = @BrCode AND AcNo = @AcNo;   -- the date of the last entry made for the account
    SELECT @From AS [From (last entry)], GETDATE() AS [To (now)];
    SELECT * FROM dbo.vw_AccountDateHistory      WHERE BrCode = @BrCode AND AcNo = RTRIM(@AcNo) AND UploadedAt >= @From ORDER BY UploadedAt;
    SELECT * FROM dbo.vw_AccountShareDateHistory WHERE BrCode = @BrCode AND AcNo = RTRIM(@AcNo) AND UploadedAt >= @From ORDER BY ShareCo, UploadedAt;
    SELECT BrCode, AcNo, SrNo, RTRIM(ShareCo) AS ShareCo, Action, ShareUnit, ShareAmt, TotShareAmt, OldShareAmt, OldTotShareAmt, ActionByName, ActionAt, Remarks
    FROM dbo.SecurityMasterHistory WHERE BrCode = @BrCode AND RTRIM(AcNo) = RTRIM(@AcNo) AND ActionAt >= @From ORDER BY ActionAt;   -- every entry / valuation change with who and when
END
GO
-- try:  EXEC dbo.usp_AccountHistorySince @BrCode = 1, @AcNo = '132     000000000000061600000000';
SELECT N'date history views ready' AS Result, (SELECT COUNT(*) FROM dbo.vw_AccountDateHistory) AS AccountDateRows, (SELECT COUNT(*) FROM dbo.vw_AccountShareDateHistory) AS ShareDateRows;
GO
