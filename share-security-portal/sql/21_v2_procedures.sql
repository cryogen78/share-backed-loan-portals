/* ==========================================================================================================
   21_v2_procedures.sql      Run ONCE in SSMS (administrator) on LoanShareDB after 20_v2_schema.sql. Safe to re-run (procedures are re-created).
   SQL Server 2008 R2.

   usp_SV_SyncCompanies    an upload's companies: NEW ones are added to ShareCompany, delisted ones are marked DELISTED, returning ones RELISTED,
                           and every company's new price is written to ShareMarketValue (SrNo = 0, ShareUnit = 0, Effdate = upload time).
   usp_SV_RepriceEntries   gives EVERY existing share entry the latest price of its company, keeping the record of all earlier entries:
                             authorized entries  -> a NEW authorized row (Sancdt = now, made by "PRICE UPLOAD"), the old rows stay untouched
                             pending entries     -> the pending row's price is refreshed in place (history line written)
                           A history line (SecurityMasterHistory, action REVALUED / EDITED, who + when) is written for every change.
                           Delisted companies and unmatched names are NOT repriced (they keep their last recorded value).
   usp_SV_DeleteUpload     archives an upload as DELETED (who, when, why). Its prices are removed, entries are re-priced back to the previous
                           upload's prices, company listing changes of that upload are reversed. The upload row, its Excel rows, its snapshots and
                           the original file are KEPT for audit.
   usp_SV_RestoreEntry     re-creates an entry from a history line (for example a deleted one) as a NEW PENDING entry at today's price.
   The portal logins get EXECUTE on these only (22_v2_permissions.sql): they never need direct INSERT/DELETE on SecurityMaster or ShareMarketValue.
   ========================================================================================================== */
USE LoanShareDB;
GO
IF OBJECT_ID(N'dbo.usp_SV_SyncCompanies', N'P') IS NOT NULL DROP PROCEDURE dbo.usp_SV_SyncCompanies;
GO
CREATE PROCEDURE dbo.usp_SV_SyncCompanies
    @UploadId INT, @Now DATETIME, @AllowDelist BIT
AS
BEGIN
    /* The caller creates and fills   #Seen (Symbol VARCHAR(30) PRIMARY KEY, Name VARCHAR(200) NULL, Price DECIMAL(24,6) NOT NULL)
       in the same connection before calling. */
    SET NOCOUNT ON; SET XACT_ABORT ON;
    DECLARE @added INT, @relisted INT, @delisted INT, @conflicts INT, @priced INT;

    -- 1) NEW companies (symbol not known yet, a name is present, and that name is not already used by another symbol)
    INSERT dbo.ShareCompany (Symbol, Name, ListingStatus, AddedOn, AddedByUploadId, LastSeenUploadId, LastSeenAt, LastPrice, LastPriceAt)
    SELECT S.Symbol, RTRIM(S.Name), 'LISTED', @Now, @UploadId, @UploadId, @Now, S.Price, @Now
    FROM #Seen S
    WHERE S.Name IS NOT NULL AND LEN(RTRIM(LTRIM(S.Name))) > 0 AND LEN(RTRIM(S.Name)) <= 100
      AND NOT EXISTS (SELECT 1 FROM dbo.ShareCompany C WHERE C.Symbol = S.Symbol)
      AND NOT EXISTS (SELECT 1 FROM dbo.ShareCompany C2 WHERE C2.Name = RTRIM(S.Name));
    SET @added = @@ROWCOUNT;
    INSERT dbo.ShareCompanyHistory (UploadId, Symbol, Name, Event, EventAt, LastPrice, Note)
    SELECT @UploadId, C.Symbol, C.Name, 'ADDED', @Now, C.LastPrice, N'New in the uploaded file'
    FROM dbo.ShareCompany C WHERE C.AddedByUploadId = @UploadId;

    SELECT @conflicts = COUNT(*) FROM #Seen S
    WHERE S.Name IS NOT NULL AND LEN(RTRIM(LTRIM(S.Name))) > 0
      AND NOT EXISTS (SELECT 1 FROM dbo.ShareCompany C WHERE C.Symbol = S.Symbol);          -- symbol still unknown: its name belongs to another symbol or is too long

    -- 2) companies that were delisted and are back in the file
    INSERT dbo.ShareCompanyHistory (UploadId, Symbol, Name, Event, EventAt, LastPrice, Note)
    SELECT @UploadId, C.Symbol, C.Name, 'RELISTED', @Now, S.Price, N'Back in the uploaded file'
    FROM dbo.ShareCompany C JOIN #Seen S ON S.Symbol = C.Symbol WHERE C.ListingStatus = 'DELISTED';
    SET @relisted = @@ROWCOUNT;
    UPDATE C SET ListingStatus = 'LISTED', DelistedOn = NULL, DelistedByUploadId = NULL
    FROM dbo.ShareCompany C JOIN #Seen S ON S.Symbol = C.Symbol WHERE C.ListingStatus = 'DELISTED';

    -- 3) every company seen in this file
    UPDATE C SET LastSeenUploadId = @UploadId, LastSeenAt = @Now, LastPrice = S.Price, LastPriceAt = @Now
    FROM dbo.ShareCompany C JOIN #Seen S ON S.Symbol = C.Symbol;

    -- 4) listed companies that are NOT in the file any more -> DELISTED (their last recorded price stays in LastPrice / LastPriceAt)
    SET @delisted = 0;
    IF @AllowDelist = 1
    BEGIN
        INSERT dbo.ShareCompanyHistory (UploadId, Symbol, Name, Event, EventAt, LastPrice, Note)
        SELECT @UploadId, C.Symbol, C.Name, 'DELISTED', @Now, C.LastPrice, N'Not in the uploaded file any more'
        FROM dbo.ShareCompany C WHERE C.ListingStatus = 'LISTED' AND (C.LastSeenUploadId IS NULL OR C.LastSeenUploadId <> @UploadId);
        SET @delisted = @@ROWCOUNT;
        UPDATE C SET ListingStatus = 'DELISTED', DelistedOn = @Now, DelistedByUploadId = @UploadId
        FROM dbo.ShareCompany C WHERE C.ListingStatus = 'LISTED' AND (C.LastSeenUploadId IS NULL OR C.LastSeenUploadId <> @UploadId);
    END;

    -- 5) the price of every listed company of the file (one row per company name; old rows are never touched = price history)
    INSERT dbo.ShareMarketValue (SrNo, ShareCo, ShareUnit, Effdate, SharMktVal)
    SELECT 0, C.Name, 0, @Now, MAX(ROUND(S.Price, 4))
    FROM #Seen S JOIN dbo.ShareCompany C ON C.Symbol = S.Symbol
    WHERE C.ListingStatus = 'LISTED' AND LEN(RTRIM(C.Name)) <= 100
    GROUP BY C.Name;
    SET @priced = @@ROWCOUNT;

    SELECT @added AS CompaniesAdded, @relisted AS CompaniesRelisted, @delisted AS CompaniesDelisted, @conflicts AS NotAdded, @priced AS PricesWritten;
    -- which company each symbol of the file ended up as
    SELECT S.Symbol, RTRIM(C.Name) AS LinkedName, C.ListingStatus FROM #Seen S LEFT JOIN dbo.ShareCompany C ON C.Symbol = S.Symbol;
END
GO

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

IF OBJECT_ID(N'dbo.usp_SV_DeleteUpload', N'P') IS NOT NULL DROP PROCEDURE dbo.usp_SV_DeleteUpload;
GO
CREATE PROCEDURE dbo.usp_SV_DeleteUpload
    @UploadId INT, @By VARCHAR(30), @ByName VARCHAR(100), @Reason NVARCHAR(300)
AS
BEGIN
    SET NOCOUNT ON; SET XACT_ABORT ON;
    DECLARE @eff DATETIME, @status VARCHAR(10), @rc INT, @now DATETIME, @nPrices INT, @nRelisted INT, @nRemoved INT, @nMarked INT, @ins INT, @upd INT, @nopx INT, @del INT, @why VARCHAR(120);
    SET @now = GETDATE();
    BEGIN TRAN;
    EXEC @rc = sp_getapplock @Resource = N'ShareValueUpload', @LockMode = N'Exclusive', @LockOwner = N'Transaction', @LockTimeout = 20000;   -- same lock as an upload
    IF @rc < 0 BEGIN ROLLBACK TRAN; RAISERROR('Another upload or delete is running right now. Try again in a minute.', 16, 1); RETURN; END;
    SELECT @eff = UploadedAt, @status = Status FROM dbo.ShareUploadBatch WHERE UploadId = @UploadId;
    IF @eff IS NULL BEGIN ROLLBACK TRAN; RAISERROR('Upload not found.', 16, 1); RETURN; END;
    IF @status = 'DELETED' BEGIN ROLLBACK TRAN; RAISERROR('This upload was already deleted (it is kept in the archive).', 16, 1); RETURN; END;

    -- 1) the prices this upload wrote
    DELETE V FROM dbo.ShareMarketValue V
    WHERE V.SrNo = 0 AND V.ShareUnit = 0 AND V.Effdate = @eff
      AND EXISTS (SELECT 1 FROM dbo.ShareMarketData D WHERE D.UploadId = @UploadId AND D.ShareCo = V.ShareCo);
    SET @nPrices = @@ROWCOUNT;

    -- 2) reverse the listing changes of this upload
    INSERT dbo.ShareCompanyHistory (UploadId, Symbol, Name, Event, EventAt, LastPrice, Note)
    SELECT @UploadId, C.Symbol, C.Name, 'RELISTED', @now, C.LastPrice, N'Upload #' + CAST(@UploadId AS NVARCHAR(12)) + N' was deleted'
    FROM dbo.ShareCompany C WHERE C.ListingStatus = 'DELISTED' AND C.DelistedByUploadId = @UploadId;
    SET @nRelisted = @@ROWCOUNT;
    UPDATE C SET ListingStatus = 'LISTED', DelistedOn = NULL, DelistedByUploadId = NULL
    FROM dbo.ShareCompany C WHERE C.ListingStatus = 'DELISTED' AND C.DelistedByUploadId = @UploadId;

    -- companies this upload added: removed when nothing refers to them any more, otherwise marked DELISTED
    SELECT C.Symbol, C.Name INTO #Added FROM dbo.ShareCompany C WHERE C.AddedByUploadId = @UploadId;
    INSERT dbo.ShareCompanyHistory (UploadId, Symbol, Name, Event, EventAt, LastPrice, Note)
    SELECT @UploadId, A.Symbol, A.Name, 'REMOVED', @now, NULL, N'Added by upload #' + CAST(@UploadId AS NVARCHAR(12)) + N', which was deleted'
    FROM #Added A WHERE NOT EXISTS (SELECT 1 FROM dbo.SecurityMaster S WHERE RTRIM(S.ShareCo) = RTRIM(A.Name))
      AND NOT EXISTS (SELECT 1 FROM dbo.ShareMarketValue V WHERE V.SrNo = 0 AND V.ShareUnit = 0 AND V.ShareCo = A.Name);
    SET @nRemoved = @@ROWCOUNT;
    DELETE C FROM dbo.ShareCompany C JOIN #Added A ON A.Symbol = C.Symbol AND A.Name = C.Name
    WHERE NOT EXISTS (SELECT 1 FROM dbo.SecurityMaster S WHERE RTRIM(S.ShareCo) = RTRIM(A.Name))
      AND NOT EXISTS (SELECT 1 FROM dbo.ShareMarketValue V WHERE V.SrNo = 0 AND V.ShareUnit = 0 AND V.ShareCo = A.Name);
    UPDATE C SET ListingStatus = 'DELISTED', DelistedOn = @now, DelistedByUploadId = @UploadId
    FROM dbo.ShareCompany C JOIN #Added A ON A.Symbol = C.Symbol AND A.Name = C.Name WHERE C.ListingStatus = 'LISTED';
    SET @nMarked = @@ROWCOUNT;

    -- last recorded price of every company = the newest price that is left
    UPDATE C SET LastPrice = P.SharMktVal, LastPriceAt = P.Effdate
    FROM dbo.ShareCompany C
    CROSS APPLY (SELECT TOP 1 V.SharMktVal, V.Effdate FROM dbo.ShareMarketValue V WHERE V.SrNo = 0 AND V.ShareUnit = 0 AND V.ShareCo = C.Name ORDER BY V.Effdate DESC) P;

    -- 3) archive: the row, its Excel rows, its snapshots and the original file all stay
    UPDATE dbo.ShareUploadBatch SET Status = 'DELETED', DeletedAt = @now, DeletedBy = @By, DeletedByName = @ByName, DeleteReason = @Reason WHERE UploadId = @UploadId;

    -- 4) every entry goes back to the price of the previous upload (new records, nothing is overwritten)
    SET @why = 'Prices restored: upload #' + CAST(@UploadId AS VARCHAR(12)) + ' was deleted';
    EXEC dbo.usp_SV_RepriceEntries @UploadId = @UploadId, @Now = @now, @By = @By, @ByName = @ByName, @Why = @why,
         @Inserted = @ins OUTPUT, @Updated = @upd OUTPUT, @NoPrice = @nopx OUTPUT, @Delisted = @del OUTPUT;
    COMMIT TRAN;
    SELECT @UploadId AS UploadId, @nPrices AS PricesRemoved, @nRelisted AS CompaniesRelisted, @nRemoved AS CompaniesRemoved, @nMarked AS CompaniesMarkedDelisted,
           @ins AS EntriesRepriced, @upd AS PendingEntriesRepriced;
END
GO

IF OBJECT_ID(N'dbo.usp_SV_RestoreEntry', N'P') IS NOT NULL DROP PROCEDURE dbo.usp_SV_RestoreEntry;
GO
CREATE PROCEDURE dbo.usp_SV_RestoreEntry
    @HistId BIGINT, @By VARCHAR(30), @ByName VARCHAR(100)
AS
BEGIN
    SET NOCOUNT ON; SET XACT_ABORT ON;
    DECLARE @br INT, @ac VARCHAR(32), @co VARCHAR(100), @unit INT, @act VARCHAR(20), @px DECIMAL(24,6), @sr INT, @sanc DECIMAL(19,4), @tot DECIMAL(19,4), @rc INT, @key NVARCHAR(255), @day DATETIME, @name VARCHAR(100);
    SELECT @br = BrCode, @ac = AcNo, @co = ShareCo, @unit = ShareUnit, @act = Action FROM dbo.SecurityMasterHistory WHERE HistId = @HistId;
    IF @br IS NULL BEGIN RAISERROR('History line not found.', 16, 1); RETURN; END;
    IF @unit IS NULL OR @unit < 1 BEGIN RAISERROR('This history line has no share units, so it cannot be restored.', 16, 1); RETURN; END;
    IF @act NOT IN ('DELETED', 'EDITED', 'REVALUED', 'ADDED', 'AUTHORIZED', 'MIGRATED') BEGIN RAISERROR('This kind of history line cannot be restored.', 16, 1); RETURN; END;
    SET @key = N'SecurityMaster:' + CAST(@br AS NVARCHAR(12)) + N'/' + @ac;
    BEGIN TRAN;
    EXEC @rc = sp_getapplock @Resource = @key, @LockMode = N'Exclusive', @LockOwner = N'Transaction', @LockTimeout = 10000;   -- same lock the entry portal takes per account
    IF @rc < 0 BEGIN ROLLBACK TRAN; RAISERROR('Another user is saving this account right now. Try again.', 16, 1); RETURN; END;
    -- the company must be listed and have a price
    SELECT TOP 1 @name = M.Name FROM (SELECT X.Name FROM dbo.ShareCompany X WHERE X.Name = RTRIM(@co) AND X.ListingStatus = 'LISTED'
        UNION ALL SELECT RTRIM(A.CompanyName) FROM dbo.ShareCompanyAlias A JOIN dbo.ShareCompany X ON X.Name = RTRIM(A.CompanyName) AND X.ListingStatus = 'LISTED' WHERE RTRIM(A.AliasName) = RTRIM(@co)) M;
    IF @name IS NULL BEGIN ROLLBACK TRAN; RAISERROR('This share is not listed in the latest uploaded file, so the entry cannot be restored.', 16, 1); RETURN; END;
    SELECT TOP 1 @px = SharMktVal FROM dbo.ShareMarketValue WHERE SrNo = 0 AND ShareUnit = 0 AND ShareCo = @name AND Effdate <= GETDATE() ORDER BY Effdate DESC;
    IF @px IS NULL BEGIN ROLLBACK TRAN; RAISERROR('No uploaded price exists for this share yet.', 16, 1); RETURN; END;
    SELECT TOP 1 @sanc = b.TotSancLimit FROM dbo.CoreSanction b WHERE b.LBrCode = @br AND b.PrdAcctId = @ac AND b.EffFromDate <= GETDATE() ORDER BY b.EffFromDate DESC;
    SELECT @sr = ISNULL(MAX(t.SrNo), 0) + 1 FROM (SELECT SrNo FROM dbo.SecurityMaster WHERE BrCode = @br AND AcNo = @ac UNION ALL SELECT SrNo FROM dbo.SecurityMasterHistory WHERE BrCode = @br AND AcNo = @ac) t;
    SET @px = ROUND(@px, 4);
    SET @tot = CAST(ROUND(CAST(@unit AS DECIMAL(19,4)) * @px, 4) AS DECIMAL(19,4));
    SET @day = CAST(CAST(GETDATE() AS DATE) AS DATETIME);
    INSERT dbo.SecurityMaster (BrCode, AcNo, Sancdt, SancAmt, SrNo, ShareCo, ShareUnit, ShareAmt, TotShareAmt, TotShareAmtEffDate, MakerName, MakerDate, CheckerName, CheckerDate, ModifiedBy, ModifiedDate)
    VALUES (@br, @ac, @day, @sanc, @sr, @name, @unit, @px, @tot, GETDATE(), @By, GETDATE(), 'PENDING', GETDATE(), @By, GETDATE());
    INSERT dbo.SecurityMasterHistory (BrCode, AcNo, Sancdt, SrNo, ShareCo, Action, ShareUnit, ShareAmt, TotShareAmt, TotShareAmtEffDate, Remarks, ActionBy, ActionByName, ActionAt)
    VALUES (@br, RTRIM(@ac), @day, @sr, @name, 'ADDED', @unit, @px, @tot, GETDATE(), 'Restored from history line #' + CAST(@HistId AS VARCHAR(20)), @By, @ByName, GETDATE());
    COMMIT TRAN;
    SELECT @br AS BrCode, @ac AS AcNo, @sr AS SrNo, @name AS ShareCo, @unit AS ShareUnit, @px AS PricePerShare, @tot AS TotShareAmt;
END
GO
SELECT N'v2 procedures ready' AS Result, COUNT(*) AS Procedures_expect_4 FROM sys.procedures WHERE name IN (N'usp_SV_SyncCompanies', N'usp_SV_RepriceEntries', N'usp_SV_DeleteUpload', N'usp_SV_RestoreEntry');
GO
