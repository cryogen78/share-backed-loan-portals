/* ==========================================================================================================
   55_reprice_with_previous_close.sql     Run ONCE in SSMS (administrator) in the portal database (LoanShareDB).  Safe to re-run.
   NOT run against your server from here.

   WHAT IT CHANGES (11-12-2026)
     The Share Security portal always values shares with the P Close / Previous Close column of the uploaded Excel.
     usp_SV_RepriceEntries - the procedure that gives every share entry its new price at each upload (and again after an upload is deleted) -
     now takes that price from the P Close column of the latest active upload (dbo.ShareMarketData, RowKind PRIMARY, column PrevClose)
     instead of the Last column (dbo.ShareMarketValue).  Nothing else of the procedure changed; ALTER keeps its permissions.
     A company with no P Close in the latest file gets no new price (it is counted in @NoPrice), exactly like a company with no price before.

   The entries already stored keep their present price until the next upload (or run the optional block at the end of this script once).
   ========================================================================================================== */
USE LoanShareDB;
GO
ALTER PROCEDURE dbo.usp_SV_RepriceEntries
    @UploadId INT, @Now DATETIME, @By VARCHAR(30), @ByName VARCHAR(100), @Why VARCHAR(120),
    @Inserted INT OUTPUT, @Updated INT OUTPUT, @NoPrice INT OUTPUT, @Delisted INT OUTPUT
AS
BEGIN
    SET NOCOUNT ON; SET XACT_ABORT ON;
    DECLARE @own BIT; SET @own = CASE WHEN @@TRANCOUNT = 0 THEN 1 ELSE 0 END;
    IF @own = 1 BEGIN TRAN;
    SET @Inserted = 0; SET @Updated = 0;

    -- THE PRICE OF AN ENTRY IS THE P Close / Previous Close COLUMN of the latest ACTIVE uploaded Excel (never the Last column).
    -- The latest active upload is used: at an upload it is the new file, at a deletion (batch already marked DELETED) it is the file before it.
    DECLARE @src INT;
    SELECT TOP 1 @src = UploadId FROM dbo.ShareUploadBatch WHERE Status = 'ACTIVE' ORDER BY UploadedAt DESC, UploadId DESC;
    IF @src IS NULL SET @src = @UploadId;
    SELECT Z.ShareCo, Z.SharMktVal INTO #Px
    FROM (SELECT C.Name AS ShareCo, M.PrevClose AS SharMktVal,
                 ROW_NUMBER() OVER (PARTITION BY C.Name ORDER BY CASE WHEN M.Isin IS NOT NULL AND RTRIM(C.Isin) = RTRIM(M.Isin) THEN 0 ELSE 1 END, M.DataId) AS rn
          FROM dbo.ShareMarketData M
          JOIN dbo.ShareCompany C ON (M.Isin IS NOT NULL AND RTRIM(C.Isin) = RTRIM(M.Isin)) OR RTRIM(C.Symbol) = RTRIM(M.Symbol)
          WHERE M.UploadId = @src AND M.RowKind = 'PRIMARY' AND M.PrevClose > 0) Z
    WHERE Z.rn = 1;
    CREATE UNIQUE CLUSTERED INDEX IX_Px ON #Px (ShareCo);

    -- which company does each Share Co text of the entries mean: the exact name, else an alias (older spelling)
    SELECT DISTINCT RTRIM(S.ShareCo) AS HeldName INTO #Held FROM dbo.SecurityMaster S;
    SELECT H.HeldName, COALESCE(C.Name, C2.Name) AS CoName, COALESCE(C.ListingStatus, C2.ListingStatus) AS ListingStatus
    INTO #Map
    FROM #Held H
    OUTER APPLY (SELECT TOP 1 X.Name, X.ListingStatus FROM dbo.ShareCompany X WHERE X.Name = H.HeldName ORDER BY CASE X.ListingStatus WHEN 'LISTED' THEN 0 ELSE 1 END) C
    OUTER APPLY (SELECT TOP 1 X.Name, X.ListingStatus FROM dbo.ShareCompanyAlias A JOIN dbo.ShareCompany X ON X.Name = RTRIM(A.CompanyName)
                 WHERE RTRIM(A.AliasName) = H.HeldName ORDER BY CASE X.ListingStatus WHEN 'LISTED' THEN 0 ELSE 1 END) C2;
    CREATE CLUSTERED INDEX IX_Map ON #Map (HeldName);

    -- the current (newest) row of every share line
    SELECT L.BrCode, L.AcNo, L.SrNo, L.ShareCo, L.Sancdt, L.SancAmt, L.ShareUnit, L.ShareAmt, L.TotShareAmt, L.Status, L.MakerName, L.MakerDate, L.CheckerName, L.CheckerDate, M.CoName, M.ListingStatus, P.SharMktVal AS NewPx
    INTO #Cur
    FROM (SELECT S.*, ROW_NUMBER() OVER (PARTITION BY S.BrCode, S.AcNo, S.SrNo, S.ShareCo ORDER BY S.Sancdt DESC) AS rn FROM dbo.SecurityMaster S) L
    JOIN #Map M ON M.HeldName = RTRIM(L.ShareCo)
    LEFT JOIN #Px P ON P.ShareCo = M.CoName
    WHERE L.rn = 1;

    SELECT @NoPrice = COUNT(*) FROM #Cur WHERE CoName IS NULL OR (NewPx IS NULL AND ListingStatus = 'LISTED');
    SELECT @Delisted = COUNT(*) FROM #Cur WHERE ListingStatus = 'DELISTED';

    -- lines whose stored price differs from the company's latest price
    SELECT C.*, ROUND(C.NewPx, 4) AS Px4, CAST(ROUND(CAST(C.ShareUnit AS DECIMAL(19,4)) * ROUND(C.NewPx, 4), 4) AS DECIMAL(19,4)) AS NewTot
    INTO #Chg
    FROM #Cur C
    WHERE C.ListingStatus = 'LISTED' AND C.NewPx IS NOT NULL
      AND CAST(C.ShareUnit AS DECIMAL(38,4)) * ROUND(C.NewPx, 4) < 999999999999999
      AND (C.ShareAmt IS NULL OR C.ShareAmt <> ROUND(C.NewPx, 4) OR C.TotShareAmt <> CAST(ROUND(CAST(C.ShareUnit AS DECIMAL(19,4)) * ROUND(C.NewPx, 4), 4) AS DECIMAL(19,4)));

    -- authorized lines: a NEW authorized row, earlier rows stay as the record
    INSERT dbo.SecurityMaster (BrCode, AcNo, Sancdt, SancAmt, SrNo, ShareCo, ShareUnit, ShareAmt, TotShareAmt, TotShareAmtEffDate,
                               MakerName, MakerDate, CheckerName, CheckerDate, Status, ModifiedBy, ModifiedDate)
    SELECT BrCode, AcNo, @Now, SancAmt, SrNo, ShareCo, ShareUnit, Px4, NewTot, @Now, MakerName, MakerDate, CheckerName, CheckerDate, 1, 'PRICE UPLOAD', @Now   -- maker and checker stay the REAL ones of the entry; only ModifiedBy says the price came from an Excel upload
    FROM #Chg WHERE Status = 1;
    SET @Inserted = @@ROWCOUNT;
    INSERT dbo.SecurityMasterHistory (BrCode, AcNo, Sancdt, SrNo, ShareCo, Action, ShareUnit, ShareAmt, TotShareAmt, TotShareAmtEffDate,
                                      OldShareCo, OldShareUnit, OldShareAmt, OldTotShareAmt, Remarks, ActionBy, ActionByName, ActionAt)
    SELECT BrCode, RTRIM(AcNo), @Now, SrNo, RTRIM(ShareCo), 'REVALUED', ShareUnit, Px4, NewTot, @Now,
           RTRIM(ShareCo), ShareUnit, ShareAmt, TotShareAmt, LEFT(@Why, 200), @By, @ByName, @Now
    FROM #Chg WHERE Status = 1;

    -- pending lines: refreshed in place (they were entered at an older price)
    UPDATE S SET ShareAmt = C.Px4, TotShareAmt = C.NewTot, TotShareAmtEffDate = @Now, ModifiedBy = 'PRICE UPLOAD', ModifiedDate = @Now
    FROM dbo.SecurityMaster S
    JOIN #Chg C ON C.BrCode = S.BrCode AND C.AcNo = S.AcNo AND C.Sancdt = S.Sancdt AND C.SrNo = S.SrNo AND C.ShareCo = S.ShareCo
    WHERE C.Status = 0;
    SET @Updated = @@ROWCOUNT;
    INSERT dbo.SecurityMasterHistory (BrCode, AcNo, Sancdt, SrNo, ShareCo, Action, ShareUnit, ShareAmt, TotShareAmt, TotShareAmtEffDate,
                                      OldShareCo, OldShareUnit, OldShareAmt, OldTotShareAmt, Remarks, ActionBy, ActionByName, ActionAt)
    SELECT BrCode, RTRIM(AcNo), Sancdt, SrNo, RTRIM(ShareCo), 'EDITED', ShareUnit, Px4, NewTot, @Now,
           RTRIM(ShareCo), ShareUnit, ShareAmt, TotShareAmt, LEFT(@Why + N' (entry still pending)', 200), @By, @ByName, @Now
    FROM #Chg WHERE Status = 0;

    IF @own = 1 COMMIT;
END
GO
/* OPTIONAL - run ONCE if the stored entries should be valued with P Close straight away instead of at the next upload.
   (Remove the two comment marks.)  It writes 'REVALUED' history rows like an upload does.

DECLARE @n DATETIME = GETDATE(), @i INT, @u INT, @np INT, @d INT, @up INT;
SELECT TOP 1 @up = UploadId FROM dbo.ShareUploadBatch WHERE Status = 'ACTIVE' ORDER BY UploadedAt DESC, UploadId DESC;
EXEC dbo.usp_SV_RepriceEntries @UploadId = @up, @Now = @n, @By = 'SYSTEM', @ByName = 'P Close column (script 55)', @Why = 'Prices changed to the P Close column',
     @Inserted = @i OUTPUT, @Updated = @u OUTPUT, @NoPrice = @np OUTPUT, @Delisted = @d OUTPUT;
SELECT @i AS AuthorizedEntriesRevalued, @u AS PendingEntriesRevalued, @np AS NoPrice, @d AS Delisted;
*/
GO
SELECT N'usp_SV_RepriceEntries now uses the P Close column' AS Result, OBJECT_DEFINITION(OBJECT_ID(N'dbo.usp_SV_RepriceEntries')) AS Definition_contains_PrevClose_expect_yes_below,
       CASE WHEN OBJECT_DEFINITION(OBJECT_ID(N'dbo.usp_SV_RepriceEntries')) LIKE N'%M.PrevClose%' THEN 'yes' ELSE 'NO - not changed' END AS Changed;
GO
