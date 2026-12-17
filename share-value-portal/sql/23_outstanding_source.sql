/* ==========================================================================================================
   23_outstanding_source.sql    OUTSTANDING (LOAN BALANCE) = CoreBalance.Balance4          (database change 04-12-2026, version 5: 09-12-2026 every read of the core table uses WITH (NOLOCK) so the portals never block / wait on core banking)
   Run in SSMS (administrator) in a query window CONNECTED TO 127.0.0.1,1433 (the server that holds LoanShareDB, the portals' database: SecurityMaster ...).
   Core banking's CoreBalance is in database COREBANKDB on the SAME server and has one row per account per day (CblDate), millions of rows.
   Reading that table live for every screen would be slow, so this script:
     1. reads the LATEST day's Balance4 of every account from COREBANKDB.dbo.CoreBalance (only the last @days days are fetched),
     2. keeps it in the small local table dbo.OutstandingCache,
     3. makes dbo.vw_SV_Outstanding read that table (BrCode, AcNo, BalDate, BalOs)  -> both portals use it, nothing else changes,
     4. creates dbo.usp_SV_RefreshOutstanding : run it again (or schedule it, see the end) whenever the outstanding must be refreshed.
   Needs 00_setup_LoanShareDB_and_core_link.sql first (read right for portal_app on CoreBalance). Safe to run again.
   ========================================================================================================== */
USE LoanShareDB;
GO
DECLARE @thisServer sysname = @@SERVERNAME;
IF DB_NAME() <> N'LoanShareDB'
BEGIN
    RAISERROR('STOP: database LoanShareDB was not found on THIS server (connected to: %s). Connect this query window to the server that holds LoanShareDB and run again. NOTHING was changed.', 16, 1, @thisServer);
    SET NOEXEC ON;     -- everything below is skipped
END
GO
/* STEP 0 - CoreBalance must be readable from this server: it lives in database COREBANKDB on the same instance, so no linked server is needed (@linked = NULL below).
   Test:  SELECT TOP 1 * FROM COREBANKDB.dbo.CoreBalance;   (or SELECT TOP 1 * FROM dbo.CoreBalance; through the synonym made by 00_setup_LoanShareDB_and_core_link.sql)
   Only if CoreBalance were on ANOTHER server: create a linked server to it once and put its name in @linked. */
GO
DECLARE @linked  sysname = NULL;    -- NULL = COREBANKDB is on THIS server (127.0.0.1,1433, where LoanShareDB lives).  Only if it were on another server: the name of a LINKED SERVER
DECLARE @srcDb   sysname = N'COREBANKDB';
DECLARE @tbl     sysname = N'CoreBalance';
DECLARE @colBr   sysname = N'LBrCode';
DECLARE @colAc   sysname = N'PrdAcctId';
DECLARE @colBal  sysname = N'Balance4';
DECLARE @colDate sysname = N'CblDate';
DECLARE @days    int     = 120;            -- recent days (counted back from the newest day in CoreBalance) that are fetched; the latest row of each account inside this window is used. CoreBalance holds a row only when an account's balance changes, so a window of a few weeks misses loans that were not touched. An account with no row in it shows "outstanding not available"

IF @linked IS NOT NULL AND NOT EXISTS (SELECT 1 FROM sys.servers WHERE name = @linked)
    RAISERROR('The linked server [%s] does not exist on this server - create it first, or put NULL in @linked when the core database is on this server. NOTHING was changed.', 16, 1, @linked);
ELSE
BEGIN
    DECLARE @sql nvarchar(max), @src nvarchar(600) = CASE WHEN @linked IS NULL THEN QUOTENAME(@srcDb) ELSE QUOTENAME(@linked) + N'.' + QUOTENAME(@srcDb) END;
    CREATE TABLE #cols (Pos INT, ColumnName sysname);
    BEGIN TRY
        SET @sql = N'SELECT c.column_id, c.name FROM ' + @src + N'.sys.columns c JOIN ' + @src + N'.sys.objects o ON o.object_id = c.object_id AND o.name = N''' + @tbl + N'''';
        INSERT #cols EXEC (@sql);
    END TRY
    BEGIN CATCH
        DECLARE @em nvarchar(400) = ERROR_MESSAGE();
        RAISERROR('Could not read %s from this server: %s  NOTHING was changed.', 16, 1, @src, @em);
    END CATCH
    /* STEP 1 - the columns of CoreBalance */
    SELECT Pos, ColumnName FROM #cols ORDER BY Pos;
    DECLARE @missing nvarchar(400) = N'';
    IF NOT EXISTS (SELECT 1 FROM #cols) SET @missing = N' (no columns of ' + @tbl + N' were returned)';
    IF NOT EXISTS (SELECT 1 FROM #cols WHERE ColumnName = @colBr)   SET @missing += N' ' + @colBr;
    IF NOT EXISTS (SELECT 1 FROM #cols WHERE ColumnName = @colAc)   SET @missing += N' ' + @colAc;
    IF NOT EXISTS (SELECT 1 FROM #cols WHERE ColumnName = @colBal)  SET @missing += N' ' + @colBal;
    IF NOT EXISTS (SELECT 1 FROM #cols WHERE ColumnName = @colDate) SET @missing += N' ' + @colDate;
    IF @missing <> N''
        RAISERROR('CoreBalance problem:%s . NOTHING was changed (the portals keep working as before).', 16, 1, @missing);
    ELSE
    BEGIN
        /* STEP 2 - the local table, the two refresh procedures and the view */
        IF OBJECT_ID(N'dbo.OutstandingCache', N'U') IS NULL
            CREATE TABLE dbo.OutstandingCache (BrCode INT NOT NULL, AcNo CHAR(32) NOT NULL, BalDate DATETIME NOT NULL, BalOs DECIMAL(19,4) NULL, LoadedAt DATETIME NOT NULL CONSTRAINT DF_OutstandingCache_At DEFAULT (GETDATE()), CONSTRAINT PK_OutstandingCache PRIMARY KEY (BrCode, AcNo));
        IF OBJECT_ID(N'dbo.usp_SV_RefreshOutstanding', N'P') IS NOT NULL DROP PROCEDURE dbo.usp_SV_RefreshOutstanding;
        IF OBJECT_ID(N'dbo.usp_SV_RefreshOneOutstanding', N'P') IS NOT NULL DROP PROCEDURE dbo.usp_SV_RefreshOneOutstanding;
        DECLARE @n nvarchar(10) = CAST(@days AS nvarchar(10));
        DECLARE @tb nvarchar(700) = @src + N'.dbo.' + QUOTENAME(@tbl);
        /* A) ONE account, LIVE: the newest row of CoreBalance for that account, whatever its date. The portals call this every time an account is opened. */
        SET @sql = N'CREATE PROCEDURE dbo.usp_SV_RefreshOneOutstanding @br INT, @ac CHAR(32) AS
/* Takes the row with the NEWEST ' + @colDate + N' of this account from ' + @tbl + N' (' + @colBal + N') into dbo.OutstandingCache. */
BEGIN
    SET NOCOUNT ON;
    CREATE TABLE #one (BalDate DATETIME, Bal FLOAT);
    INSERT #one SELECT TOP 1 b.' + QUOTENAME(@colDate) + N', b.' + QUOTENAME(@colBal) + N' FROM ' + @tb + N' b WITH (NOLOCK) WHERE b.' + QUOTENAME(@colBr) + N' = @br AND b.' + QUOTENAME(@colAc) + N' = @ac ORDER BY b.' + QUOTENAME(@colDate) + N' DESC;
    IF EXISTS (SELECT 1 FROM #one)
    BEGIN
        IF EXISTS (SELECT 1 FROM dbo.OutstandingCache WHERE BrCode = @br AND AcNo = @ac)
            UPDATE c SET c.BalDate = o.BalDate, c.BalOs = ABS(o.Bal), c.LoadedAt = GETDATE() FROM dbo.OutstandingCache c CROSS JOIN #one o WHERE c.BrCode = @br AND c.AcNo = @ac;
        ELSE
            INSERT dbo.OutstandingCache (BrCode, AcNo, BalDate, BalOs) SELECT @br, @ac, o.BalDate, ABS(o.Bal) FROM #one o;
    END
    ELSE IF NOT EXISTS (SELECT 1 FROM dbo.OutstandingCache WHERE BrCode = @br AND AcNo = @ac)
        INSERT dbo.OutstandingCache (BrCode, AcNo, BalDate, BalOs) VALUES (@br, @ac, ''19000101'', NULL);   -- marker: looked up, the account has no row in CoreBalance
END';
        EXEC (@sql);
        /* B) ALL accounts: the last N days before the newest day of CoreBalance, plus every share-security account that is not in the cache yet (200 per run). Safe to run often. */
        SET @sql = N'CREATE PROCEDURE dbo.usp_SV_RefreshOutstanding AS
/* Updates dbo.OutstandingCache with the newest ' + @colBal + N' of every account that has a row in the last ' + @n + N' days of ' + @tbl + N' (counted from its newest day). Source: CoreBalance.Balance4. */
BEGIN
    SET NOCOUNT ON;
    DECLARE @rc INT;
    EXEC @rc = sp_getapplock @Resource = N''usp_SV_RefreshOutstanding'', @LockMode = N''Exclusive'', @LockOwner = N''Session'', @LockTimeout = 0;
    IF @rc < 0 RETURN;      -- another refresh is running right now
    BEGIN TRY
        DECLARE @maxd DATETIME, @from DATETIME;
        SELECT @maxd = MAX(m.' + QUOTENAME(@colDate) + N') FROM ' + @tb + N' m WITH (NOLOCK);
        IF @maxd IS NULL RAISERROR(''CoreBalance holds no rows at all - the cache was NOT changed.'', 16, 1);
        SET @from = DATEADD(day, -' + @n + N', CAST(CONVERT(CHAR(10), @maxd, 120) AS DATETIME));
        IF @maxd < DATEADD(day, -3, GETDATE()) PRINT ''WARNING: the newest day in CoreBalance is '' + CONVERT(CHAR(10), @maxd, 120) + '' - the source is not up to date, so the portals show that older outstanding.'';
        CREATE TABLE #raw (BrCode INT, AcNo CHAR(32) COLLATE DATABASE_DEFAULT, BalDate DATETIME, Bal FLOAT);   -- COLLATE: a temp table otherwise takes the collation of tempdb and clashes with this database (Msg 468)
        INSERT #raw SELECT b.' + QUOTENAME(@colBr) + N', b.' + QUOTENAME(@colAc) + N', b.' + QUOTENAME(@colDate) + N', b.' + QUOTENAME(@colBal) + N' FROM ' + @tb + N' b WITH (NOLOCK) WHERE b.' + QUOTENAME(@colDate) + N' >= @from;
        SELECT x.BrCode, x.AcNo, x.BalDate, x.Bal INTO #lat FROM (SELECT r.*, ROW_NUMBER() OVER (PARTITION BY r.BrCode, r.AcNo ORDER BY r.BalDate DESC) AS rn FROM #raw r) x WHERE x.rn = 1;
        BEGIN TRAN;
            UPDATE c SET c.BalDate = l.BalDate, c.BalOs = ABS(l.Bal), c.LoadedAt = GETDATE() FROM dbo.OutstandingCache c JOIN #lat l ON l.BrCode = c.BrCode AND l.AcNo = c.AcNo WHERE l.BalDate >= c.BalDate;
            INSERT dbo.OutstandingCache (BrCode, AcNo, BalDate, BalOs) SELECT l.BrCode, l.AcNo, l.BalDate, ABS(l.Bal) FROM #lat l WHERE NOT EXISTS (SELECT 1 FROM dbo.OutstandingCache c WHERE c.BrCode = l.BrCode AND c.AcNo = l.AcNo);
        COMMIT;
        DECLARE @b INT, @a CHAR(32);
        DECLARE cur CURSOR LOCAL FAST_FORWARD FOR SELECT TOP 200 s.BrCode, s.AcNo FROM (SELECT DISTINCT BrCode, AcNo FROM dbo.SecurityMaster) s WHERE NOT EXISTS (SELECT 1 FROM dbo.OutstandingCache o WHERE o.BrCode = s.BrCode AND o.AcNo = s.AcNo);
        OPEN cur; FETCH NEXT FROM cur INTO @b, @a;
        WHILE @@FETCH_STATUS = 0 BEGIN EXEC dbo.usp_SV_RefreshOneOutstanding @b, @a; FETCH NEXT FROM cur INTO @b, @a; END
        CLOSE cur; DEALLOCATE cur;
    END TRY
    BEGIN CATCH
        IF @@TRANCOUNT > 0 ROLLBACK;
        DECLARE @e NVARCHAR(400) = ERROR_MESSAGE();
        EXEC sp_releaseapplock @Resource = N''usp_SV_RefreshOutstanding'', @LockOwner = N''Session'';
        RAISERROR(''Outstanding refresh failed: %s'', 16, 1, @e);
        RETURN;
    END CATCH
    EXEC sp_releaseapplock @Resource = N''usp_SV_RefreshOutstanding'', @LockOwner = N''Session'';
    SELECT COUNT(*) AS AccountsInCache, MAX(BalDate) AS LatestBalanceDate, MAX(LoadedAt) AS LastLoadedAt FROM dbo.OutstandingCache WHERE BalOs IS NOT NULL;
END';
        EXEC (@sql);
        IF OBJECT_ID(N'dbo.vw_SV_Outstanding', N'V') IS NOT NULL DROP VIEW dbo.vw_SV_Outstanding;
        EXEC (N'CREATE VIEW dbo.vw_SV_Outstanding AS /* Outstanding = CoreBalance.Balance4 (row with the newest date of each account), kept by dbo.usp_SV_RefreshOneOutstanding / usp_SV_RefreshOutstanding */ SELECT BrCode, AcNo, BalDate, BalOs FROM dbo.OutstandingCache WHERE BalOs IS NOT NULL');
        IF SUSER_ID(N'portal_app') IS NOT NULL EXEC (N'GRANT SELECT ON dbo.vw_SV_Outstanding TO portal_app; GRANT SELECT ON dbo.OutstandingCache TO portal_app; GRANT EXECUTE ON dbo.usp_SV_RefreshOneOutstanding TO portal_app; GRANT EXECUTE ON dbo.usp_SV_RefreshOutstanding TO portal_app;');
        PRINT 'Created. Loading the outstanding now (the last ' + @n + ' days of CoreBalance + the newest row of every share-security account)...';
        EXEC dbo.usp_SV_RefreshOutstanding;
    END
    DROP TABLE #cols;
END
GO
/* STEP 3 - what the portals will show, for the accounts that hold share security */
IF OBJECT_ID(N'dbo.OutstandingCache', N'U') IS NOT NULL
BEGIN
    SELECT COUNT(*) AS AccountsWithShares, SUM(CASE WHEN o.BrCode IS NULL THEN 0 ELSE 1 END) AS AccountsFoundInCoreBalance, MAX(o.BalDate) AS LatestBalanceDate
    FROM (SELECT DISTINCT BrCode, AcNo FROM dbo.SecurityMaster) s LEFT JOIN dbo.OutstandingCache o ON o.BrCode = s.BrCode AND o.AcNo = s.AcNo;
    SELECT TOP 20 s.BrCode, RTRIM(s.AcNo) AS AcNo, o.BalDate AS BalanceDate, o.BalOs AS Outstanding_Balance4
    FROM (SELECT DISTINCT BrCode, AcNo FROM dbo.SecurityMaster) s LEFT JOIN dbo.OutstandingCache o ON o.BrCode = s.BrCode AND o.AcNo = s.AcNo ORDER BY s.BrCode, s.AcNo;
END
GO
SET NOEXEC OFF;
GO
/* HOW IT STAYS CURRENT: whenever an account is opened the portals call  dbo.usp_SV_RefreshOneOutstanding  (the NEWEST CoreBalance row of THAT account, live), and the all-accounts lists / uploads call  dbo.usp_SV_RefreshOutstanding  at most every 10 minutes.
   You may still schedule it, as an extra:  the outstanding in the portals for accounts nobody opened is the last time  EXEC dbo.usp_SV_RefreshOutstanding  ran. Schedule it, e.g. a SQL Server Agent job (step type T-SQL, database LoanShareDB, command
   EXEC dbo.usp_SV_RefreshOutstanding;) every day after core banking's end of day, or every 30-60 minutes if CoreBalance is updated during the day. */
