/* ==========================================================================================================
   00_setup_LoanShareDB_and_core_link.sql      STEP 1.   Run ONCE in SSMS as an administrator (sysadmin) CONNECTED TO  127.0.0.1,1433.
   Safe to re-run (nothing is dropped except the three synonyms, which are rebuilt).   NOT run against your server from here:
   read the Messages tab and send me anything that is red.

   THE LAYOUT (one server: 127.0.0.1,1433)
     COREBANKDB      the core banking database. Tables CoreBalance (Balance4 = outstanding), CoreSanction (sanction limits), CoreAccount (account master).
                      The portals only READ them. Nothing is ever written to COREBANKDB.
     LoanShareDB   NEW database. EVERYTHING the three portals own and change: users, share entries, prices, uploads, maker/checker,
                      LTV / margin snapshots, account history, audit logs and the history tables. Created below if it is not there yet.

   WHAT THIS SCRIPT DOES
     1) checks that database COREBANKDB and its three core tables exist on this server;
     2) creates database LoanShareDB when it does not exist;
     3) creates the SQL login of the portals (portal_app = DB_USER / DB_PASSWORD of the .env) when it does not exist, with a user in LoanShareDB
        (read / write / execute there);
     4) creates the SYNONYMS  dbo.CoreBalance, dbo.CoreSanction, dbo.CoreAccount  in LoanShareDB  ->  COREBANKDB.<schema>.<same name>.
        The portals and every script keep writing  dbo.CoreAccount  etc.; only these three lines say where the core tables really are.
     5) gives the login SELECT (read only) on the three core tables inside COREBANKDB.
   NEXT: the scripts in RUN-ORDER-LoanShareDB.txt, then 90_copy_existing_data_into_LoanShareDB.sql, then the .env of the three portals.
   ========================================================================================================== */
SET NOCOUNT ON;
USE master;
GO
IF DB_ID(N'COREBANKDB') IS NULL
BEGIN
    DECLARE @gs nvarchar(128) = CAST(@@SERVERNAME AS nvarchar(128));
    RAISERROR('Database COREBANKDB does not exist on this server (connected to: %s). Connect this window to 127.0.0.1,1433 (Object Explorer > Connect > Database Engine) and open a NEW query window there. NOTHING was changed.', 16, 1, @gs);
    SET NOEXEC ON;     -- everything below is skipped (close this window, or run SET NOEXEC OFF)
END
GO
IF DB_ID(N'LoanShareDB') IS NULL
BEGIN
    -- the new database gets the SAME collation as the core database: the portals compare text columns of both (e.g. CoreAccount.PrdAcctId = SecurityMaster.AcNo),
    -- and two different collations give "Msg 468 Cannot resolve the collation conflict"
    DECLARE @coll sysname = CAST(DATABASEPROPERTYEX(N'COREBANKDB', 'Collation') AS sysname), @cdb nvarchar(400);
    SET @cdb = N'CREATE DATABASE LoanShareDB COLLATE ' + @coll;
    EXEC (@cdb);
    PRINT 'Database LoanShareDB created with collation ' + @coll + '.';
END
ELSE IF CAST(DATABASEPROPERTYEX(N'LoanShareDB', 'Collation') AS sysname) <> CAST(DATABASEPROPERTYEX(N'COREBANKDB', 'Collation') AS sysname)
    RAISERROR('LoanShareDB already exists but its collation (%s) differs from COREBANKDB (%s): this causes Msg 468 collation conflicts. If it holds no data yet, DROP DATABASE LoanShareDB and run this script again.', 16, 1, N'see sys.databases', N'see sys.databases');
ELSE PRINT 'Database LoanShareDB already exists (same collation as COREBANKDB).';
GO
USE LoanShareDB;
GO
DECLARE @core          sysname       = N'COREBANKDB';   -- <<< the database that holds CoreBalance / CoreSanction / CoreAccount (change it only if the core tables are in another database of this server)
DECLARE @appLogin      sysname       = N'portal_app';    -- <<< CHANGE if your portals sign in with another SQL login
DECLARE @appPassword   nvarchar(128) = N'';              -- <<< type the DB_PASSWORD of the portals' .env here: the login is CREATED if it does not exist on this server
DECLARE @resetPassword bit           = 0;                -- 1 = the login exists but "Login failed" appears: set its password to @appPassword
DECLARE @sql nvarchar(max), @t sysname, @schema sysname, @found int, @msg nvarchar(600);

IF SERVERPROPERTY('IsIntegratedSecurityOnly') = 1
    PRINT 'WARNING: this server accepts WINDOWS logins only. The portals (DB_AUTH=sql) need "SQL Server and Windows Authentication mode": Server Properties > Security, then restart the SQL Server service.';

/* ---- 1) the SQL login and its user in LoanShareDB ---- */
IF SUSER_ID(@appLogin) IS NULL AND @appPassword <> N''
BEGIN
    SET @sql = N'CREATE LOGIN ' + QUOTENAME(@appLogin) + N' WITH PASSWORD = N''' + REPLACE(@appPassword, N'''', N'''''') + N''', CHECK_POLICY = OFF, DEFAULT_DATABASE = [LoanShareDB]';
    EXEC (@sql);
    PRINT 'Login ' + @appLogin + ' created.';
END
ELSE IF SUSER_ID(@appLogin) IS NOT NULL AND @resetPassword = 1 AND @appPassword <> N''
BEGIN
    SET @sql = N'ALTER LOGIN ' + QUOTENAME(@appLogin) + N' WITH PASSWORD = N''' + REPLACE(@appPassword, N'''', N'''''') + N''', CHECK_POLICY = OFF; ALTER LOGIN ' + QUOTENAME(@appLogin) + N' ENABLE;';
    EXEC (@sql);
    PRINT 'Password of login ' + @appLogin + ' set.';
END
IF SUSER_ID(@appLogin) IS NULL
    RAISERROR('There is no login %s on this server: type its password in @appPassword at the top of this script (it is the DB_PASSWORD of the .env) and run the script again.', 16, 1, @appLogin);
ELSE
BEGIN
    IF DATABASE_PRINCIPAL_ID(@appLogin) IS NULL
    BEGIN
        SET @sql = N'CREATE USER ' + QUOTENAME(@appLogin) + N' FOR LOGIN ' + QUOTENAME(@appLogin); EXEC (@sql);
    END
    SET @sql = N'EXEC sp_addrolemember N''db_datareader'', ' + QUOTENAME(@appLogin, '''') + N'; EXEC sp_addrolemember N''db_datawriter'', ' + QUOTENAME(@appLogin, '''') + N'; GRANT EXECUTE TO ' + QUOTENAME(@appLogin) + N';';
    EXEC (@sql);
    PRINT 'Login ' + @appLogin + ' may read / write / execute in LoanShareDB.';
END

/* ---- 2) the three synonyms to the core tables (the schema of each table is looked up in the core database) ---- */
DECLARE c CURSOR LOCAL FAST_FORWARD FOR SELECT N'CoreBalance' UNION ALL SELECT N'CoreSanction' UNION ALL SELECT N'CoreAccount';
OPEN c; FETCH NEXT FROM c INTO @t;
WHILE @@FETCH_STATUS = 0
BEGIN
    SET @schema = NULL;
    SET @sql = N'SELECT TOP (1) @s = sc.name FROM ' + QUOTENAME(@core) + N'.sys.tables tb JOIN ' + QUOTENAME(@core) + N'.sys.schemas sc ON sc.schema_id = tb.schema_id WHERE tb.name = @n ORDER BY CASE WHEN sc.name = N''dbo'' THEN 0 ELSE 1 END';
    EXEC sp_executesql @sql, N'@n sysname, @s sysname OUTPUT', @n = @t, @s = @schema OUTPUT;
    IF @schema IS NULL
    BEGIN
        SET @msg = N'Table ' + @t + N' was NOT found in database ' + @core + N' (it may be a view there, or in another database): no synonym was made for it. Run  SELECT name FROM sys.databases  and look for the database that holds ' + @t + N', then change @core at the top of this script.';
        RAISERROR('%s', 11, 1, @msg);
    END
    ELSE IF OBJECT_ID(N'dbo.' + @t, N'U') IS NOT NULL
    BEGIN
        SET @msg = N'dbo.' + @t + N' is a TABLE (an old copy of the core table) in LoanShareDB. Drop or rename it, then run this script again: the portals must read the live table in ' + @core + N'.';
        RAISERROR('%s', 11, 1, @msg);
    END
    ELSE
    BEGIN
        IF EXISTS (SELECT 1 FROM sys.synonyms WHERE name = @t AND schema_id = SCHEMA_ID(N'dbo')) EXEC (N'DROP SYNONYM dbo.' + @t);
        SET @sql = N'CREATE SYNONYM dbo.' + QUOTENAME(@t) + N' FOR ' + QUOTENAME(@core) + N'.' + QUOTENAME(@schema) + N'.' + QUOTENAME(@t);
        EXEC (@sql);
        PRINT 'Synonym dbo.' + @t + ' -> ' + @core + '.' + @schema + '.' + @t;
        /* ---- 3) read-only right on that core table (inside the core database) ---- */
        IF SUSER_ID(@appLogin) IS NOT NULL
        BEGIN TRY
            SET @sql = N'USE ' + QUOTENAME(@core) + N'; IF DATABASE_PRINCIPAL_ID(N' + QUOTENAME(@appLogin, '''') + N') IS NULL CREATE USER ' + QUOTENAME(@appLogin) + N' FOR LOGIN ' + QUOTENAME(@appLogin) + N';
                        GRANT SELECT ON ' + QUOTENAME(@schema) + N'.' + QUOTENAME(@t) + N' TO ' + QUOTENAME(@appLogin) + N';';
            EXEC (@sql);
            PRINT 'Login ' + @appLogin + ' may only READ ' + @core + '.' + @schema + '.' + @t + '.';
        END TRY
        BEGIN CATCH
            SET @msg = N'Could not give ' + @appLogin + N' the SELECT right on ' + @core + N'.' + @t + N': ' + ERROR_MESSAGE() + N'  -> ask the administrator of ' + @core + N' to run: GRANT SELECT ON ' + @t + N' TO ' + QUOTENAME(@appLogin) + N' (in database ' + @core + N').';
            RAISERROR('%s', 11, 1, @msg);
        END CATCH
    END
    FETCH NEXT FROM c INTO @t;
END
CLOSE c; DEALLOCATE c;
GO
SET NOEXEC OFF;
GO
/* ---- proof: the three core tables must answer through the synonyms (as the administrator running this script) ---- */
IF DB_ID(N'LoanShareDB') IS NOT NULL AND DB_NAME() = N'LoanShareDB'
   AND OBJECT_ID(N'dbo.CoreBalance', N'SN') IS NOT NULL AND OBJECT_ID(N'dbo.CoreSanction', N'SN') IS NOT NULL AND OBJECT_ID(N'dbo.CoreAccount', N'SN') IS NOT NULL
BEGIN
    SELECT N'CoreBalance' AS CoreTable, COUNT_BIG(*) AS Rows, MAX(CblDate) AS NewestDay FROM dbo.CoreBalance WITH (NOLOCK)
    UNION ALL SELECT N'CoreSanction', COUNT_BIG(*), NULL FROM dbo.CoreSanction WITH (NOLOCK)
    UNION ALL SELECT N'CoreAccount', COUNT_BIG(*), NULL FROM dbo.CoreAccount WITH (NOLOCK);
    SELECT name AS Synonym, base_object_name AS PointsTo FROM sys.synonyms WHERE name IN (N'CoreBalance', N'CoreSanction', N'CoreAccount') ORDER BY name;
END
GO
