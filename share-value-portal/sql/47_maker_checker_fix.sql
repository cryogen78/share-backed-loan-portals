/* ==========================================================================================================
   47_maker_checker_fix.sql     Run ONCE in SSMS (administrator) in the portal database (LoanShareDB).  Safe to re-run.   NOT run against your server from here.

   PROBLEM   Every price upload added a new authorized row to SecurityMaster for each entry whose price changed, and wrote "PRICE UPLOAD" as its
             Maker and Checker.  The portal shows the newest row of an entry, so entries showed "PRICE UPLOAD" instead of the real maker and checker.
   FIX       1) the procedure usp_SV_RepriceEntries now copies the REAL maker / checker (and their dates) of the entry into the new row
                (ModifiedBy = 'PRICE UPLOAD' still says that the price came from an Excel upload);
             2) this script repairs the rows already written: each row made by PRICE UPLOAD takes the maker / checker of the nearest EARLIER row of the same
                share line (Br, Ac No, Sr No, Share Co) that has a real maker / checker.  Rows with no earlier real row are left as they are and listed.
   ========================================================================================================== */
USE LoanShareDB;
GO
/* 1) the procedure */
IF OBJECT_ID(N'dbo.usp_SV_RepriceEntries', N'P') IS NOT NULL DROP PROCEDURE dbo.usp_SV_RepriceEntries;
GO
CREATE PROCEDURE dbo.usp_SV_RepriceEntries
    @UploadId INT, @Now DATETIME, @By VARCHAR(30), @ByName VARCHAR(100), @Why VARCHAR(120),
    @Inserted INT OUTPUT, @Updated INT OUTPUT, @NoPrice INT OUTPUT, @Delisted INT OUTPUT
AS
BEGIN
    SET NOCOUNT ON; SET XACT_ABORT ON;
    DECLARE @own BIT; SET @own = CASE WHEN @@TRANCOUNT = 0 THEN 1 ELSE 0 END;
    IF @own = 1 BEGIN TRAN;
    SET @Inserted = 0; SET @Updated = 0;

    -- latest price per company name (company price rows: SrNo = 0 and ShareUnit = 0)
    SELECT V.ShareCo, V.SharMktVal INTO #Px
    FROM (SELECT ShareCo, SharMktVal, ROW_NUMBER() OVER (PARTITION BY ShareCo ORDER BY Effdate DESC) AS rn
          FROM dbo.ShareMarketValue WHERE SrNo = 0 AND ShareUnit = 0 AND Effdate <= @Now) V
    WHERE V.rn = 1;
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


/* 2) repair.  Nothing is deleted; only MakerName / MakerDate / CheckerName / CheckerDate of PRICE UPLOAD rows are filled from the real earlier row. */
UPDATE S SET MakerName = R.MakerName, MakerDate = R.MakerDate, CheckerName = R.CheckerName, CheckerDate = R.CheckerDate
FROM dbo.SecurityMaster S
CROSS APPLY (SELECT TOP 1 E.MakerName, E.MakerDate, E.CheckerName, E.CheckerDate
             FROM dbo.SecurityMaster E
             WHERE E.BrCode = S.BrCode AND E.AcNo = S.AcNo AND E.SrNo = S.SrNo AND E.ShareCo = S.ShareCo AND E.Sancdt < S.Sancdt
               AND RTRIM(ISNULL(E.MakerName, '')) <> 'PRICE UPLOAD' AND RTRIM(ISNULL(E.CheckerName, '')) <> 'PRICE UPLOAD'
             ORDER BY E.Sancdt DESC) R
WHERE RTRIM(ISNULL(S.MakerName, '')) = 'PRICE UPLOAD' OR RTRIM(ISNULL(S.CheckerName, '')) = 'PRICE UPLOAD';
SELECT @@ROWCOUNT AS Rows_repaired;
GO
SELECT BrCode, AcNo, SrNo, RTRIM(ShareCo) AS ShareCo, Sancdt, MakerName, CheckerName AS Still_PRICE_UPLOAD_no_earlier_real_row
FROM dbo.SecurityMaster WHERE RTRIM(ISNULL(MakerName, '')) = 'PRICE UPLOAD' OR RTRIM(ISNULL(CheckerName, '')) = 'PRICE UPLOAD';
GO
