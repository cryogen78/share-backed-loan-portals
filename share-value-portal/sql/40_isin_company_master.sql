/* ==========================================================================================================
   40_isin_company_master.sql      Run ONCE in SSMS (administrator) on server 127.0.0.1,1433, database LoanShareDB. Safe to re-run.
   Written for SQL Server 2008 R2 (no TRY_CONVERT / IIF / CONCAT / THROW / OFFSET).
   Run AFTER scripts 20, 21, 22 (version 2) and BEFORE starting the new portals.

   WHAT IT DOES  (new Excel format of 2 Dec 2026: sheet "NIFTY 500" = primary, sheet "BSE 500" = display only)
     ShareCompany          + Isin, PreviousClose, PreviousCloseAt, MasterUploadId, MasterUpdatedAt
                           The four master fields of a company are Symbol, Name, Isin, PreviousClose. ISIN is the LOOKUP KEY: an upload finds a company by ISIN
                           first, then by Symbol, then by the exact Name (older rows that have no ISIN yet) and fills / updates the four fields every time.
                           The physical primary key stays (Symbol, Name) because both portals and all old entries join on it; uniqueness of ISIN is guaranteed
                           by the upload procedure (a plain index on Isin makes the lookup fast).
     ShareCompanyHistory   + Isin, and more event types: RENAMED, SYMBOL_CHANGED, ISIN_SET
     ShareMarketData       + Isin, RowKind (PRIMARY = NIFTY 500 company, INDEX = the index row, DISPLAY = BSE 500 sheet, OTHER = any other sheet); LastPx may be empty,
                           so EVERY row of EVERY sheet of every upload is kept (also rows without a price)
     usp_SV_SyncCompanies  replaced: ISIN-aware, updates Symbol / Name / Isin / PreviousClose of ShareCompany at EVERY upload (same two result sets as before)
   Nothing is dropped or deleted.
   ========================================================================================================== */
USE LoanShareDB;
GO
IF OBJECT_ID(N'dbo.ShareCompany', N'U') IS NULL OR OBJECT_ID(N'dbo.ShareMarketData', N'U') IS NULL OR OBJECT_ID(N'dbo.ShareCompanyHistory', N'U') IS NULL OR COL_LENGTH(N'dbo.ShareCompany', N'ListingStatus') IS NULL
BEGIN
    RAISERROR('ShareCompany / ShareMarketData / ShareCompanyHistory are missing or version 2 is not installed. Run sql\20_v2_schema.sql, 21_v2_procedures.sql and 22_v2_permissions.sql first.', 16, 1);
    SET NOEXEC ON;
END;
GO

/* ---------- 1) ShareCompany: the four master fields ---------- */
IF COL_LENGTH(N'dbo.ShareCompany', N'Isin')            IS NULL ALTER TABLE dbo.ShareCompany ADD Isin VARCHAR(12) NULL;
IF COL_LENGTH(N'dbo.ShareCompany', N'PreviousClose')   IS NULL ALTER TABLE dbo.ShareCompany ADD PreviousClose DECIMAL(24,6) NULL;
IF COL_LENGTH(N'dbo.ShareCompany', N'PreviousCloseAt') IS NULL ALTER TABLE dbo.ShareCompany ADD PreviousCloseAt DATETIME NULL;
IF COL_LENGTH(N'dbo.ShareCompany', N'MasterUploadId')  IS NULL ALTER TABLE dbo.ShareCompany ADD MasterUploadId INT NULL;
IF COL_LENGTH(N'dbo.ShareCompany', N'MasterUpdatedAt') IS NULL ALTER TABLE dbo.ShareCompany ADD MasterUpdatedAt DATETIME NULL;
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ShareCompany_Isin' AND object_id = OBJECT_ID(N'dbo.ShareCompany'))
    CREATE INDEX IX_ShareCompany_Isin ON dbo.ShareCompany (Isin);
GO

/* ---------- 2) company history: ISIN and the new event types ---------- */
IF COL_LENGTH(N'dbo.ShareCompanyHistory', N'Isin') IS NULL ALTER TABLE dbo.ShareCompanyHistory ADD Isin VARCHAR(12) NULL;
GO
IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_ShareCompanyHistory_Event' AND parent_object_id = OBJECT_ID(N'dbo.ShareCompanyHistory'))
    ALTER TABLE dbo.ShareCompanyHistory DROP CONSTRAINT CK_ShareCompanyHistory_Event;
GO
ALTER TABLE dbo.ShareCompanyHistory ADD CONSTRAINT CK_ShareCompanyHistory_Event
    CHECK (Event IN ('ADDED', 'DELISTED', 'RELISTED', 'REMOVED', 'RENAMED', 'SYMBOL_CHANGED', 'ISIN_SET'));
GO

/* ---------- 3) every row of every sheet of every upload ---------- */
IF COL_LENGTH(N'dbo.ShareMarketData', N'Isin')    IS NULL ALTER TABLE dbo.ShareMarketData ADD Isin VARCHAR(12) NULL;
IF COL_LENGTH(N'dbo.ShareMarketData', N'RowKind') IS NULL ALTER TABLE dbo.ShareMarketData ADD RowKind VARCHAR(8) NULL;
GO
ALTER TABLE dbo.ShareMarketData ALTER COLUMN LastPx DECIMAL(24,6) NULL;       -- rows without a price (index rows, empty feeds) are kept too
GO
UPDATE dbo.ShareMarketData SET RowKind = 'PRIMARY' WHERE RowKind IS NULL;      -- everything stored before this version came from the price sheet
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ShareMarketData_Isin' AND object_id = OBJECT_ID(N'dbo.ShareMarketData'))
    CREATE INDEX IX_ShareMarketData_Isin ON dbo.ShareMarketData (Isin, UploadId);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ShareMarketData_UploadKind' AND object_id = OBJECT_ID(N'dbo.ShareMarketData'))
    CREATE INDEX IX_ShareMarketData_UploadKind ON dbo.ShareMarketData (UploadId, RowKind);
GO

/* ---------- 4) the upload's companies -> ShareCompany (ISIN-aware) ---------- */
IF OBJECT_ID(N'dbo.usp_SV_SyncCompanies', N'P') IS NOT NULL DROP PROCEDURE dbo.usp_SV_SyncCompanies;
GO
CREATE PROCEDURE dbo.usp_SV_SyncCompanies
    @UploadId INT, @Now DATETIME, @AllowDelist BIT
AS
BEGIN
    /* The caller creates and fills, in the same connection, before calling:
         #Seen (Symbol VARCHAR(30) PRIMARY KEY, Name VARCHAR(200) NULL, Price DECIMAL(24,6) NOT NULL, Isin VARCHAR(12) NULL, PrevClose DECIMAL(24,6) NULL)
       = the rows of the PRIMARY sheet (NIFTY 500) that have a usable "Last" price.

       A company of the file is found in ShareCompany by   1) ISIN   2) Symbol (when the company has no other ISIN)   3) exact Name (when the company has no ISIN yet).
       Then, at EVERY upload, the master fields are brought up to date: Symbol, Name, Isin, PreviousClose (+ LastPrice / LastSeen).
       A changed Name keeps the old spelling as an alias (ShareCompanyAlias), so old share entries still find their company and price. */
    SET NOCOUNT ON; SET XACT_ABORT ON;
    DECLARE @added INT, @relisted INT, @delisted INT, @conflicts INT, @priced INT, @renamed INT, @isinSet INT, @symChanged INT;
    SET @renamed = 0; SET @isinSet = 0; SET @symChanged = 0;

    /* 0) which company does each seen row mean?  one company per row, one row per company */
    CREATE TABLE #Link (Symbol VARCHAR(30) COLLATE DATABASE_DEFAULT NOT NULL PRIMARY KEY, CoSymbol VARCHAR(30) COLLATE DATABASE_DEFAULT NOT NULL, CoName VARCHAR(200) COLLATE DATABASE_DEFAULT NOT NULL, How TINYINT NOT NULL);
    INSERT #Link (Symbol, CoSymbol, CoName, How)
    SELECT S.Symbol, M.Symbol, M.Name, M.How
    FROM #Seen S
    CROSS APPLY (
        SELECT TOP 1 X.Symbol, X.Name, X.How FROM (
            SELECT C.Symbol, C.Name, 1 AS How, CASE C.ListingStatus WHEN 'LISTED' THEN 0 ELSE 1 END AS Pri FROM dbo.ShareCompany C WHERE S.Isin IS NOT NULL AND C.Isin = S.Isin
            UNION ALL
            SELECT C.Symbol, C.Name, 2, CASE C.ListingStatus WHEN 'LISTED' THEN 0 ELSE 1 END FROM dbo.ShareCompany C WHERE C.Symbol = S.Symbol AND (C.Isin IS NULL OR S.Isin IS NULL OR C.Isin = S.Isin)
            UNION ALL
            SELECT C.Symbol, C.Name, 3, CASE C.ListingStatus WHEN 'LISTED' THEN 0 ELSE 1 END FROM dbo.ShareCompany C WHERE S.Name IS NOT NULL AND C.Isin IS NULL AND C.Name = RTRIM(S.Name)
        ) X ORDER BY X.How, X.Pri
    ) M;
    -- a company can be claimed by only one row of the file (the first by ISIN-match quality, then by symbol)
    DELETE L FROM #Link L
    WHERE EXISTS (SELECT 1 FROM #Link L2 WHERE L2.CoSymbol = L.CoSymbol AND L2.CoName = L.CoName AND (L2.How < L.How OR (L2.How = L.How AND L2.Symbol < L.Symbol)));

    /* 1) companies already known: bring Symbol / Name / Isin up to date (each change is written to ShareCompanyHistory) */
    -- 1a) ISIN filled in (older companies that had none)
    INSERT dbo.ShareCompanyHistory (UploadId, Symbol, Name, Event, EventAt, LastPrice, Note, Isin)
    SELECT @UploadId, C.Symbol, C.Name, 'ISIN_SET', @Now, C.LastPrice, N'ISIN set to ' + S.Isin, S.Isin
    FROM #Link L JOIN #Seen S ON S.Symbol = L.Symbol JOIN dbo.ShareCompany C ON C.Symbol = L.CoSymbol AND C.Name = L.CoName
    WHERE S.Isin IS NOT NULL AND C.Isin IS NULL AND NOT EXISTS (SELECT 1 FROM dbo.ShareCompany D WHERE D.Isin = S.Isin);
    SET @isinSet = @@ROWCOUNT;
    UPDATE C SET Isin = S.Isin
    FROM #Link L JOIN #Seen S ON S.Symbol = L.Symbol JOIN dbo.ShareCompany C ON C.Symbol = L.CoSymbol AND C.Name = L.CoName
    WHERE S.Isin IS NOT NULL AND C.Isin IS NULL AND NOT EXISTS (SELECT 1 FROM dbo.ShareCompany D WHERE D.Isin = S.Isin);

    -- 1b) name changed (only when the new name is free and fits ShareMarketValue.ShareCo CHAR(100)): old spelling becomes an alias
    SELECT L.CoSymbol, L.CoName AS OldName, RTRIM(S.Name) AS NewName INTO #Ren
    FROM #Link L JOIN #Seen S ON S.Symbol = L.Symbol
    WHERE S.Name IS NOT NULL AND LEN(RTRIM(LTRIM(S.Name))) > 0 AND LEN(RTRIM(S.Name)) <= 100 AND L.CoName <> RTRIM(S.Name)
      AND NOT EXISTS (SELECT 1 FROM dbo.ShareCompany D WHERE D.Name = RTRIM(S.Name));
    INSERT dbo.ShareCompanyAlias (AliasName, CompanyName, Source, CreatedBy)
    SELECT R.OldName, R.NewName, 'UPLOAD', N'upload #' + CAST(@UploadId AS VARCHAR(12))
    FROM #Ren R WHERE LEN(R.OldName) <= 100 AND NOT EXISTS (SELECT 1 FROM dbo.ShareCompanyAlias A WHERE RTRIM(A.AliasName) = R.OldName);
    INSERT dbo.ShareCompanyHistory (UploadId, Symbol, Name, Event, EventAt, LastPrice, Note, Isin)
    SELECT @UploadId, R.CoSymbol, R.NewName, 'RENAMED', @Now, C.LastPrice, N'Name was ' + R.OldName, C.Isin
    FROM #Ren R JOIN dbo.ShareCompany C ON C.Symbol = R.CoSymbol AND C.Name = R.OldName;
    SET @renamed = @@ROWCOUNT;
    UPDATE C SET Name = R.NewName
    FROM #Ren R JOIN dbo.ShareCompany C ON C.Symbol = R.CoSymbol AND C.Name = R.OldName;
    UPDATE L SET CoName = R.NewName FROM #Link L JOIN #Ren R ON R.CoSymbol = L.CoSymbol AND R.OldName = L.CoName;

    -- 1c) symbol changed (only when no other company already uses the new symbol)
    SELECT L.CoSymbol AS OldSymbol, S.Symbol AS NewSymbol, L.CoName INTO #Sym
    FROM #Link L JOIN #Seen S ON S.Symbol = L.Symbol
    WHERE L.CoSymbol <> S.Symbol AND NOT EXISTS (SELECT 1 FROM dbo.ShareCompany D WHERE D.Symbol = S.Symbol);
    INSERT dbo.ShareCompanyHistory (UploadId, Symbol, Name, Event, EventAt, LastPrice, Note, Isin)
    SELECT @UploadId, Y.NewSymbol, C.Name, 'SYMBOL_CHANGED', @Now, C.LastPrice, N'Symbol was ' + Y.OldSymbol, C.Isin
    FROM #Sym Y JOIN dbo.ShareCompany C ON C.Symbol = Y.OldSymbol AND C.Name = Y.CoName;
    SET @symChanged = @@ROWCOUNT;
    UPDATE C SET Symbol = Y.NewSymbol
    FROM #Sym Y JOIN dbo.ShareCompany C ON C.Symbol = Y.OldSymbol AND C.Name = Y.CoName;
    UPDATE L SET CoSymbol = Y.NewSymbol FROM #Link L JOIN #Sym Y ON Y.OldSymbol = L.CoSymbol AND Y.CoName = L.CoName;

    /* 2) NEW companies: not found by ISIN / Symbol / Name, a name is present and not used by another company */
    INSERT dbo.ShareCompany (Symbol, Name, Isin, PreviousClose, PreviousCloseAt, MasterUploadId, MasterUpdatedAt, ListingStatus, AddedOn, AddedByUploadId, LastSeenUploadId, LastSeenAt, LastPrice, LastPriceAt)
    SELECT S.Symbol, RTRIM(S.Name), S.Isin, S.PrevClose, CASE WHEN S.PrevClose IS NULL THEN NULL ELSE @Now END, @UploadId, @Now, 'LISTED', @Now, @UploadId, @UploadId, @Now, S.Price, @Now
    FROM #Seen S
    WHERE NOT EXISTS (SELECT 1 FROM #Link L WHERE L.Symbol = S.Symbol)
      AND S.Name IS NOT NULL AND LEN(RTRIM(LTRIM(S.Name))) > 0 AND LEN(RTRIM(S.Name)) <= 100
      AND NOT EXISTS (SELECT 1 FROM dbo.ShareCompany C WHERE C.Name = RTRIM(S.Name))
      AND NOT EXISTS (SELECT 1 FROM dbo.ShareCompany C2 WHERE C2.Symbol = S.Symbol)
      AND (S.Isin IS NULL OR NOT EXISTS (SELECT 1 FROM dbo.ShareCompany C3 WHERE C3.Isin = S.Isin));
    SET @added = @@ROWCOUNT;
    INSERT dbo.ShareCompanyHistory (UploadId, Symbol, Name, Event, EventAt, LastPrice, Note, Isin)
    SELECT @UploadId, C.Symbol, C.Name, 'ADDED', @Now, C.LastPrice, N'New in the uploaded file', C.Isin
    FROM dbo.ShareCompany C WHERE C.AddedByUploadId = @UploadId;
    INSERT #Link (Symbol, CoSymbol, CoName, How)
    SELECT C.Symbol, C.Symbol, C.Name, 0 FROM dbo.ShareCompany C WHERE C.AddedByUploadId = @UploadId AND NOT EXISTS (SELECT 1 FROM #Link L WHERE L.Symbol = C.Symbol);

    SELECT @conflicts = COUNT(*) FROM #Seen S WHERE NOT EXISTS (SELECT 1 FROM #Link L WHERE L.Symbol = S.Symbol);   -- name belongs to another company, name missing / too long, ISIN already used

    /* 3) companies that were delisted and are back in the file */
    INSERT dbo.ShareCompanyHistory (UploadId, Symbol, Name, Event, EventAt, LastPrice, Note, Isin)
    SELECT @UploadId, C.Symbol, C.Name, 'RELISTED', @Now, S.Price, N'Back in the uploaded file', C.Isin
    FROM #Link L JOIN #Seen S ON S.Symbol = L.Symbol JOIN dbo.ShareCompany C ON C.Symbol = L.CoSymbol AND C.Name = L.CoName WHERE C.ListingStatus = 'DELISTED';
    SET @relisted = @@ROWCOUNT;
    UPDATE C SET ListingStatus = 'LISTED', DelistedOn = NULL, DelistedByUploadId = NULL
    FROM #Link L JOIN dbo.ShareCompany C ON C.Symbol = L.CoSymbol AND C.Name = L.CoName WHERE C.ListingStatus = 'DELISTED';

    /* 4) every company seen in this file: price + the master fields of THIS upload (Symbol, Name, Isin, PreviousClose) */
    UPDATE C SET LastSeenUploadId = @UploadId, LastSeenAt = @Now, LastPrice = S.Price, LastPriceAt = @Now,
                 PreviousClose = ISNULL(S.PrevClose, C.PreviousClose), PreviousCloseAt = CASE WHEN S.PrevClose IS NULL THEN C.PreviousCloseAt ELSE @Now END,
                 MasterUploadId = @UploadId, MasterUpdatedAt = @Now
    FROM #Link L JOIN #Seen S ON S.Symbol = L.Symbol JOIN dbo.ShareCompany C ON C.Symbol = L.CoSymbol AND C.Name = L.CoName;

    /* 5) listed companies that are NOT in the file any more -> DELISTED (their last recorded price stays in LastPrice / LastPriceAt) */
    SET @delisted = 0;
    IF @AllowDelist = 1
    BEGIN
        INSERT dbo.ShareCompanyHistory (UploadId, Symbol, Name, Event, EventAt, LastPrice, Note, Isin)
        SELECT @UploadId, C.Symbol, C.Name, 'DELISTED', @Now, C.LastPrice, N'Not in the uploaded file any more', C.Isin
        FROM dbo.ShareCompany C WHERE C.ListingStatus = 'LISTED' AND (C.LastSeenUploadId IS NULL OR C.LastSeenUploadId <> @UploadId);
        SET @delisted = @@ROWCOUNT;
        UPDATE C SET ListingStatus = 'DELISTED', DelistedOn = @Now, DelistedByUploadId = @UploadId
        FROM dbo.ShareCompany C WHERE C.ListingStatus = 'LISTED' AND (C.LastSeenUploadId IS NULL OR C.LastSeenUploadId <> @UploadId);
    END;

    /* 6) the price of every listed company of the file (one row per company name; old rows are never touched = price history) */
    INSERT dbo.ShareMarketValue (SrNo, ShareCo, ShareUnit, Effdate, SharMktVal)
    SELECT 0, C.Name, 0, @Now, MAX(ROUND(S.Price, 4))
    FROM #Link L JOIN #Seen S ON S.Symbol = L.Symbol JOIN dbo.ShareCompany C ON C.Symbol = L.CoSymbol AND C.Name = L.CoName
    WHERE C.ListingStatus = 'LISTED' AND LEN(RTRIM(C.Name)) <= 100
    GROUP BY C.Name;
    SET @priced = @@ROWCOUNT;

    SELECT @added AS CompaniesAdded, @relisted AS CompaniesRelisted, @delisted AS CompaniesDelisted, @conflicts AS NotAdded, @priced AS PricesWritten,
           @renamed AS CompaniesRenamed, @isinSet AS IsinFilled, @symChanged AS SymbolsChanged;
    -- which company each symbol of the file ended up as
    SELECT S.Symbol, RTRIM(C.Name) AS LinkedName, C.ListingStatus, C.Isin
    FROM #Seen S LEFT JOIN #Link L ON L.Symbol = S.Symbol LEFT JOIN dbo.ShareCompany C ON C.Symbol = L.CoSymbol AND C.Name = L.CoName;
END
GO
SET NOEXEC OFF;
GO
SELECT N'ISIN company master ready' AS Result,
       (SELECT COUNT(*) FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.ShareCompany') AND name IN (N'Isin', N'PreviousClose', N'PreviousCloseAt', N'MasterUploadId', N'MasterUpdatedAt')) AS ShareCompanyColumns_expect_5,
       (SELECT COUNT(*) FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.ShareMarketData') AND name IN (N'Isin', N'RowKind')) AS UploadColumns_expect_2,
       (SELECT COUNT(*) FROM dbo.ShareCompany WHERE Isin IS NULL) AS CompaniesWithoutIsin_filled_by_the_next_upload;
GO
