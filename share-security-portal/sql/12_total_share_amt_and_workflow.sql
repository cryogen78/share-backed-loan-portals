/* ============================================================
   12_total_share_amt_and_workflow.sql   (run in SSMS on LoanShareDB as a DBA; safe to re-run; SQL Server 2008 R2 compatible)

   1) SecurityMaster: ShareAmt now means "Share Amt PER SHARE". New column TotShareAmt = ShareUnit x ShareAmt,
      with TotShareAmtEffDate = the day/time the total was entered (existing rows: back-filled from their entry date).
   2) SecurityMaster: ClaimedBy / ClaimedAt = the checker who has taken an entry for authorization (hidden from other checkers).
   3) SecurityMasterHistory: per-share + total columns, Remarks, and the new actions REVALUED / CLAIMED / RELEASED.
   4) The old ShareAmt recalculation triggers (ShareUnit x market value) are DISABLED (not dropped) because they would overwrite the
      per-share amount the maker types.
   Run 06 and 08 first (they create / widen the history table). Nothing is deleted by this script.
   ============================================================ */
USE LoanShareDB;
GO

/* ---- 1) + 2) SecurityMaster columns ---- */
IF COL_LENGTH(N'dbo.SecurityMaster', N'TotShareAmt') IS NULL
    ALTER TABLE dbo.SecurityMaster ADD TotShareAmt DECIMAL(19,4) NULL;
IF COL_LENGTH(N'dbo.SecurityMaster', N'TotShareAmtEffDate') IS NULL
    ALTER TABLE dbo.SecurityMaster ADD TotShareAmtEffDate DATETIME NULL;
IF COL_LENGTH(N'dbo.SecurityMaster', N'ClaimedBy') IS NULL
    ALTER TABLE dbo.SecurityMaster ADD ClaimedBy VARCHAR(30) NULL;
IF COL_LENGTH(N'dbo.SecurityMaster', N'ClaimedAt') IS NULL
    ALTER TABLE dbo.SecurityMaster ADD ClaimedAt DATETIME NULL;
GO

/* Back-fill existing rows: existing ShareAmt is treated as the per-share amount.
   Total = ShareUnit x ShareAmt, effective on the day the entry was made. */
UPDATE dbo.SecurityMaster
SET TotShareAmt = CAST(ShareUnit AS DECIMAL(38,4)) * ISNULL(ShareAmt, 0)
WHERE TotShareAmt IS NULL
  AND CAST(ShareUnit AS DECIMAL(38,4)) * ISNULL(ShareAmt, 0) < 1000000000000000;
UPDATE dbo.SecurityMaster SET TotShareAmt = 0 WHERE TotShareAmt IS NULL;   -- only if a total was too large to hold (checked below)
UPDATE dbo.SecurityMaster
SET TotShareAmtEffDate = CAST(CAST(MakerDate AS DATE) AS DATETIME)
WHERE TotShareAmtEffDate IS NULL;
GO

ALTER TABLE dbo.SecurityMaster ALTER COLUMN TotShareAmt DECIMAL(19,4) NOT NULL;
ALTER TABLE dbo.SecurityMaster ALTER COLUMN TotShareAmtEffDate DATETIME NOT NULL;
GO
IF NOT EXISTS (SELECT 1 FROM sys.default_constraints WHERE name = N'DF_SecurityMaster_TotShareAmt')
    ALTER TABLE dbo.SecurityMaster ADD CONSTRAINT DF_SecurityMaster_TotShareAmt DEFAULT (0) FOR TotShareAmt;
IF NOT EXISTS (SELECT 1 FROM sys.default_constraints WHERE name = N'DF_SecurityMaster_TotShareAmtEffDate')
    ALTER TABLE dbo.SecurityMaster ADD CONSTRAINT DF_SecurityMaster_TotShareAmtEffDate DEFAULT (GETDATE()) FOR TotShareAmtEffDate;
GO

/* ---- 3) History table ---- */
IF COL_LENGTH(N'dbo.SecurityMasterHistory', N'TotShareAmt') IS NULL        ALTER TABLE dbo.SecurityMasterHistory ADD TotShareAmt DECIMAL(19,4) NULL;
IF COL_LENGTH(N'dbo.SecurityMasterHistory', N'TotShareAmtEffDate') IS NULL ALTER TABLE dbo.SecurityMasterHistory ADD TotShareAmtEffDate DATETIME NULL;
IF COL_LENGTH(N'dbo.SecurityMasterHistory', N'OldTotShareAmt') IS NULL     ALTER TABLE dbo.SecurityMasterHistory ADD OldTotShareAmt DECIMAL(19,4) NULL;
IF COL_LENGTH(N'dbo.SecurityMasterHistory', N'Remarks') IS NULL            ALTER TABLE dbo.SecurityMasterHistory ADD Remarks VARCHAR(200) NULL;
GO
IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_SecMastHist_Action' AND parent_object_id = OBJECT_ID(N'dbo.SecurityMasterHistory'))
    ALTER TABLE dbo.SecurityMasterHistory DROP CONSTRAINT CK_SecMastHist_Action;
GO
ALTER TABLE dbo.SecurityMasterHistory
    ADD CONSTRAINT CK_SecMastHist_Action CHECK (Action IN ('ADDED','EDITED','AUTHORIZED','MIGRATED','DELETED','REVALUED','CLAIMED','RELEASED'));
GO
/* Old history lines keep NULL totals (the history table is append-only); the portal shows Units x Amt for them. */

/* ---- 4) Stop the old "ShareAmt = ShareUnit x market value" triggers from overwriting the typed per-share amount ---- */
IF OBJECT_ID(N'dbo.trg_SecurityMaster_CalculateShareAmt', N'TR') IS NOT NULL
    DISABLE TRIGGER dbo.trg_SecurityMaster_CalculateShareAmt ON dbo.SecurityMaster;
GO
IF OBJECT_ID(N'dbo.trg_ShareMarketValue_RefreshSecurity', N'TR') IS NOT NULL AND OBJECT_ID(N'dbo.ShareMarketValue', N'U') IS NOT NULL
    DISABLE TRIGGER dbo.trg_ShareMarketValue_RefreshSecurity ON dbo.ShareMarketValue;
GO

/* ---- Verify ---- */
SELECT TOP (20) BrCode, RTRIM(AcNo) AS AcNo, SrNo, RTRIM(ShareCo) AS ShareCo, ShareUnit, ShareAmt AS ShareAmtPerShare, TotShareAmt, TotShareAmtEffDate, Status, ClaimedBy, ClaimedAt
FROM dbo.SecurityMaster ORDER BY MakerDate DESC;
SELECT COUNT(*) AS RowsWhereTotalNotUnitsTimesAmt          -- expect 0 right after this script
FROM dbo.SecurityMaster
WHERE TotShareAmt <> CAST(ShareUnit AS DECIMAL(38,4)) * ISNULL(ShareAmt, 0);
SELECT name, is_disabled FROM sys.triggers WHERE name IN (N'trg_SecurityMaster_CalculateShareAmt', N'trg_ShareMarketValue_RefreshSecurity');
GO




USE LoanShareDB;
GO
Disable TRIGGER dbo.trg_SecurityMaster_CalculateShareAmt ON dbo.SecurityMaster;
GO
ENABLE TRIGGER dbo.trg_ShareMarketValue_RefreshSecurity ON dbo.ShareMarketValue;
GO
SELECT name, is_disabled FROM sys.triggers
WHERE name IN (N'trg_SecurityMaster_CalculateShareAmt', N'trg_ShareMarketValue_RefreshSecurity');