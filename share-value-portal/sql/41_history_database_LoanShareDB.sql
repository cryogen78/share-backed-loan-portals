/* ==========================================================================================================
   41_history_database_LoanShareDB.sql     Run ONCE in SSMS (administrator) on server 127.0.0.1,1433. Safe to re-run. SQL Server 2008 R2.
   Run it BEFORE 42_history_capture.sql.

   Creates the HISTORY tables in the database LoanShareDB (the portals themselves keep working in LoanShareDB; they only WRITE history here):

     ShareUploadHistory         one row per upload EVENT: UPLOADED, later DELETED (who, when, file, counts)
     ShareUploadDataHistory     EVERY row of EVERY sheet of EVERY upload (NIFTY 500 = PRIMARY, index row = INDEX, BSE 500 = DISPLAY), all columns incl. Symbol, Name, ISIN, Previous Close
     ShareCompanyMasterHistory  the ShareCompany table (Symbol, Name, ISIN, Previous Close, Last, listing status) as it was after EVERY upload
     PortalDataHistory          every INSERT / UPDATE / DELETE on every other portal table (old row + new row as XML, who, when) + one starting snapshot of the data that already exists

   These tables are APPEND-ONLY: the portal login gets INSERT and SELECT only, and UPDATE / DELETE are denied to it.
   Change the two names at the top if your login differs from portal_app.
   ========================================================================================================== */
IF DB_ID(N'LoanShareDB') IS NULL
BEGIN
    RAISERROR('Database LoanShareDB does not exist on this server. Create it first (your LoanShareDB setup script), then run this script again.', 16, 1);
    SET NOEXEC ON;
END;
GO
USE LoanShareDB;
GO

/* ---------- 1) uploads: one row per event ---------- */
IF OBJECT_ID(N'dbo.ShareUploadHistory', N'U') IS NULL
CREATE TABLE dbo.ShareUploadHistory (
    HistId            BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_ShareUploadHistory PRIMARY KEY,
    UploadId          INT            NOT NULL,                 -- ShareUploadBatch.UploadId in LoanShareDB
    Event             VARCHAR(10)    NOT NULL CONSTRAINT CK_ShareUploadHistory_Event CHECK (Event IN ('UPLOADED', 'DELETED')),
    EventAt           DATETIME       NOT NULL CONSTRAINT DF_ShareUploadHistory_EventAt DEFAULT (GETDATE()),
    UploadedAt        DATETIME       NULL,
    UploadedBy        VARCHAR(30)    NULL,
    UploadedByName    VARCHAR(100)   NULL,
    FileName          NVARCHAR(260)  NULL,
    FileType          VARCHAR(5)     NULL,
    FileHash          CHAR(64)       NULL,
    FileSizeBytes     INT            NULL,
    RowsInFile        INT            NULL,
    RowsValid         INT            NULL,
    RowsNoData        INT            NULL,
    RowsDuplicate     INT            NULL,
    RowsPrimary       INT            NULL,                     -- rows of the NIFTY 500 sheet stored in ShareUploadDataHistory
    RowsDisplay       INT            NULL,                     -- rows of the BSE 500 sheet (display only)
    CompaniesAdded    INT            NULL,
    CompaniesDelisted INT            NULL,
    EntriesRepriced   INT            NULL,
    AccountsEvaluated INT            NULL,
    AccountsAction    INT            NULL,
    Reason            NVARCHAR(300)  NULL,                     -- reason of a deletion
    ByUser            VARCHAR(30)    NULL,
    ByName            VARCHAR(100)   NULL
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ShareUploadHistory_Upload' AND object_id = OBJECT_ID(N'dbo.ShareUploadHistory'))
    CREATE INDEX IX_ShareUploadHistory_Upload ON dbo.ShareUploadHistory (UploadId, HistId);
GO

/* ---------- 2) every row of every sheet of every upload ---------- */
IF OBJECT_ID(N'dbo.ShareUploadDataHistory', N'U') IS NULL
CREATE TABLE dbo.ShareUploadDataHistory (
    HistId      BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_ShareUploadDataHistory PRIMARY KEY,
    UploadId    INT           NOT NULL,
    UploadedAt  DATETIME      NULL,
    SheetName   VARCHAR(60)   NULL,
    RowKind     VARCHAR(8)    NULL,                            -- PRIMARY / INDEX / DISPLAY / OTHER
    Symbol      VARCHAR(30)   NOT NULL,
    Name        VARCHAR(200)  NULL,                            -- "Name" column of the Excel
    Isin        VARCHAR(12)   NULL,
    PrevClose   DECIMAL(24,6) NULL,                            -- "Previous Close"
    LastPx      DECIMAL(24,6) NULL,                            -- "Last"
    NetChg      DECIMAL(24,6) NULL,
    PctChng     DECIMAL(24,6) NULL,
    Pct7d       DECIMAL(24,6) NULL,
    Pct30d      DECIMAL(24,6) NULL,
    PctYr       DECIMAL(24,6) NULL,
    Cls30d      DECIMAL(24,6) NULL,
    OpenPx      DECIMAL(24,6) NULL,
    HighPx      DECIMAL(24,6) NULL,
    LowPx       DECIMAL(24,6) NULL,
    Volume      DECIMAL(28,4) NULL,
    MktCap      DECIMAL(28,4) NULL,
    CapType     VARCHAR(40)   NULL,
    Hi52        DECIMAL(24,6) NULL,
    Hi52Date    DATETIME      NULL,
    Lo52        DECIMAL(24,6) NULL,
    Lo52Date    DATETIME      NULL,
    DelivPct    DECIMAL(24,6) NULL,
    Deliv1mPct  DECIMAL(24,6) NULL,
    QuoteTime   VARCHAR(40)   NULL,
    ExtraJson   NVARCHAR(2000) NULL,
    ShareCo     CHAR(100)     NULL,                            -- ShareCompany.Name the row was linked to (PRIMARY rows)
    ArchivedAt  DATETIME      NOT NULL CONSTRAINT DF_ShareUploadDataHistory_At DEFAULT (GETDATE())
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_SUDH_Upload' AND object_id = OBJECT_ID(N'dbo.ShareUploadDataHistory'))
    CREATE INDEX IX_SUDH_Upload ON dbo.ShareUploadDataHistory (UploadId, RowKind, Symbol);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_SUDH_Isin' AND object_id = OBJECT_ID(N'dbo.ShareUploadDataHistory'))
    CREATE INDEX IX_SUDH_Isin ON dbo.ShareUploadDataHistory (Isin, UploadId);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_SUDH_Symbol' AND object_id = OBJECT_ID(N'dbo.ShareUploadDataHistory'))
    CREATE INDEX IX_SUDH_Symbol ON dbo.ShareUploadDataHistory (Symbol, UploadId);
GO

/* ---------- 3) the ShareCompany table as it was after every upload ---------- */
IF OBJECT_ID(N'dbo.ShareCompanyMasterHistory', N'U') IS NULL
CREATE TABLE dbo.ShareCompanyMasterHistory (
    HistId        BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_ShareCompanyMasterHistory PRIMARY KEY,
    UploadId      INT           NULL,                          -- the upload that produced this state
    UploadedAt    DATETIME      NULL,
    Symbol        VARCHAR(30)   NOT NULL,
    Name          VARCHAR(200)  NOT NULL,
    Isin          VARCHAR(12)   NULL,
    PreviousClose DECIMAL(24,6) NULL,
    LastPrice     DECIMAL(24,6) NULL,
    ListingStatus VARCHAR(10)   NULL,
    ArchivedAt    DATETIME      NOT NULL CONSTRAINT DF_ShareCompanyMasterHistory_At DEFAULT (GETDATE())
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_SCMH_Isin' AND object_id = OBJECT_ID(N'dbo.ShareCompanyMasterHistory'))
    CREATE INDEX IX_SCMH_Isin ON dbo.ShareCompanyMasterHistory (Isin, UploadId);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_SCMH_Upload' AND object_id = OBJECT_ID(N'dbo.ShareCompanyMasterHistory'))
    CREATE INDEX IX_SCMH_Upload ON dbo.ShareCompanyMasterHistory (UploadId, Symbol);
GO

/* ---------- 4) every change of every other portal table ---------- */
IF OBJECT_ID(N'dbo.PortalDataHistory', N'U') IS NULL
CREATE TABLE dbo.PortalDataHistory (
    HistId      BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_PortalDataHistory PRIMARY KEY,
    ChangedAt   DATETIME       NOT NULL CONSTRAINT DF_PortalDataHistory_At DEFAULT (GETDATE()),
    SourceDb    SYSNAME        NOT NULL,                       -- LoanShareDB
    TableName   SYSNAME        NOT NULL,                       -- e.g. SecurityMaster
    Action      CHAR(1)        NOT NULL CONSTRAINT CK_PortalDataHistory_Action CHECK (Action IN ('I', 'U', 'D', 'S')),   -- Insert / Update / Delete / Starting snapshot
    RowKey      NVARCHAR(400)  NULL,                           -- the primary key values of the row, separated by |
    OldRow      XML            NULL,                           -- the row before the change (U, D)
    NewRow      XML            NULL,                           -- the row after the change (I, U, S)
    ActorHint   NVARCHAR(60)   NULL,                           -- ModifiedBy / UploadedBy / DecidedBy ... of the row, when the table has such a column
    SqlLogin    NVARCHAR(128)  NOT NULL CONSTRAINT DF_PortalDataHistory_Login DEFAULT (SUSER_SNAME()),
    HostName    NVARCHAR(128)  NULL CONSTRAINT DF_PortalDataHistory_Host DEFAULT (HOST_NAME()),
    AppName     NVARCHAR(128)  NULL CONSTRAINT DF_PortalDataHistory_App DEFAULT (APP_NAME())
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_PDH_Table' AND object_id = OBJECT_ID(N'dbo.PortalDataHistory'))
    CREATE INDEX IX_PDH_Table ON dbo.PortalDataHistory (TableName, ChangedAt) INCLUDE (Action, RowKey);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_PDH_Key' AND object_id = OBJECT_ID(N'dbo.PortalDataHistory'))
    CREATE INDEX IX_PDH_Key ON dbo.PortalDataHistory (RowKey, TableName);
GO

/* ---------- 5) permissions: the portal login may only ADD and READ history ---------- */
DECLARE @login sysname = N'portal_app';        -- login of the portals (DB_USER in their .env files)
DECLARE @sql nvarchar(max) = N'';
IF SUSER_ID(@login) IS NULL BEGIN RAISERROR('Login %s does not exist on this server. Change the name at the top of this section and run again.', 16, 1, @login); RETURN; END;
IF NOT EXISTS (SELECT 1 FROM sys.database_principals WHERE name = @login) SET @sql += N'CREATE USER ' + QUOTENAME(@login) + N' FOR LOGIN ' + QUOTENAME(@login) + N';';
SELECT @sql += N'GRANT SELECT, INSERT ON dbo.' + QUOTENAME(t) + N' TO ' + QUOTENAME(@login) + N'; DENY UPDATE, DELETE ON dbo.' + QUOTENAME(t) + N' TO ' + QUOTENAME(@login) + N';'
FROM (SELECT N'ShareUploadHistory' AS t UNION ALL SELECT N'ShareUploadDataHistory' UNION ALL SELECT N'ShareCompanyMasterHistory' UNION ALL SELECT N'PortalDataHistory') x;
EXEC (@sql);
PRINT 'History tables ready in LoanShareDB; portal login may add and read only.';
GO
SET NOEXEC OFF;
GO
SELECT N'LoanShareDB history tables' AS Result,
       (SELECT COUNT(*) FROM sys.tables WHERE name IN (N'ShareUploadHistory', N'ShareUploadDataHistory', N'ShareCompanyMasterHistory', N'PortalDataHistory')) AS Tables_expect_4;
GO
