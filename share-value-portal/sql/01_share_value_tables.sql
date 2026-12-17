/* ==========================================================================================================
   01_share_value_tables.sql        Run once in SSMS against LoanShareDB (same database as UserMaster / SecurityMaster).
   Safe to re-run: every object is created only if missing. Nothing is dropped, nothing is deleted.
   Written for SQL Server 2008 R2 (no TRY_CONVERT, IIF, CONCAT, OFFSET/FETCH, STRING_AGG).

   What it adds (the existing portal's tables are NOT changed):
     SVSession / SVAuditLog     sign-in sessions and activity log of the NEW portal only (separate from PortalSession)
     ShareUploadBatch           one row per Excel upload (who, when, file, counts) - the upload log
     ShareMarketData            every data row of every upload, all columns kept (Symbol, Name, Last, %Chng, ...) - the history of the Excel feeds
     ShareMarketValue           ALREADY EXISTS in your database; this script only creates it if it is missing. The portal INSERTS one row per
                                company per upload: SrNo = 0, ShareUnit = 0 (means "company price, not a security line"), ShareCo = company
                                name, SharMktVal = the "Last" column, Effdate = date and time of the upload. Rows are never updated or
                                deleted, so every earlier price stays = price history.
     AccountMarginSnapshot      per upload x account: sanction, share value, LTV %, Margin %, status, action sentence
     AccountMarginLine          per upload x account x share line: price used, value, LTV %, Margin %
   ========================================================================================================== */
USE LoanShareDB;
GO
IF OBJECT_ID(N'dbo.UserMaster', N'U') IS NULL OR OBJECT_ID(N'dbo.SecurityMaster', N'U') IS NULL OR OBJECT_ID(N'dbo.ShareCompany', N'U') IS NULL
BEGIN
    RAISERROR('UserMaster, SecurityMaster or ShareCompany is missing from this database. Run this script in the database used by the Share Security portal (LoanShareDB).', 16, 1);
    SET NOEXEC ON;
END;
GO

/* ---------- 1) sessions + activity log of the new portal ---------- */
IF OBJECT_ID(N'dbo.SVSession', N'U') IS NULL
CREATE TABLE dbo.SVSession (
    SessionHash CHAR(64)     NOT NULL CONSTRAINT PK_SVSession PRIMARY KEY,
    UsrCode1    VARCHAR(20)  NOT NULL,
    UsrBrCode   INT          NOT NULL,
    CreatedAt   DATETIME2(0) NOT NULL CONSTRAINT DF_SVSession_CreatedAt DEFAULT SYSUTCDATETIME(),
    ExpiresAt   DATETIME2(0) NOT NULL,
    CONSTRAINT FK_SVSession_UserMaster FOREIGN KEY (UsrCode1, UsrBrCode) REFERENCES dbo.UserMaster (UsrCode1, UsrBrCode)
);
GO
IF OBJECT_ID(N'dbo.SVAuditLog', N'U') IS NULL
CREATE TABLE dbo.SVAuditLog (
    AuditId    BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_SVAuditLog PRIMARY KEY,
    CreatedAt  DATETIME2(0)  NOT NULL CONSTRAINT DF_SVAuditLog_CreatedAt DEFAULT SYSUTCDATETIME(),
    UsrCode1   VARCHAR(20)   NULL,
    UsrBrCode  INT           NULL,
    Action     VARCHAR(100)  NOT NULL,
    EntityType VARCHAR(50)   NULL,
    EntityKey  NVARCHAR(200) NULL,
    Details    NVARCHAR(4000) NULL,
    IpAddress  VARCHAR(64)   NULL,
    UserAgent  NVARCHAR(500) NULL
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_SVAuditLog_Action_Key' AND object_id = OBJECT_ID(N'dbo.SVAuditLog'))
    CREATE INDEX IX_SVAuditLog_Action_Key ON dbo.SVAuditLog (Action, EntityKey, CreatedAt);
GO

/* ---------- 2) ShareMarketValue (exists already; created only if missing, same definition as your setup script) ---------- */
IF OBJECT_ID(N'dbo.ShareMarketValue', N'U') IS NULL
CREATE TABLE dbo.ShareMarketValue (
    SrNo INT NOT NULL,
    ShareCo CHAR(100) NOT NULL,
    ShareUnit INT NOT NULL,
    Effdate DATETIME NOT NULL,
    SharMktVal DECIMAL(19,4) NOT NULL,
    CONSTRAINT PK_ShareMarketValue PRIMARY KEY (SrNo, ShareCo, ShareUnit, Effdate),
    CONSTRAINT CK_ShareMarketValue_Value CHECK (SharMktVal >= 0),
    CONSTRAINT CK_ShareMarketValue_Unit CHECK (ShareUnit >= 0)
);
GO

/* ---------- 3) upload log ---------- */
IF OBJECT_ID(N'dbo.ShareUploadBatch', N'U') IS NULL
CREATE TABLE dbo.ShareUploadBatch (
    UploadId          INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_ShareUploadBatch PRIMARY KEY,
    UploadedAt        DATETIME      NOT NULL,          -- = Effdate written to ShareMarketValue for every company of this upload
    UploadedBy        VARCHAR(30)   NOT NULL,
    UploadedByName    VARCHAR(100)  NOT NULL,
    FileName          NVARCHAR(260) NOT NULL,
    FileHash          CHAR(64)      NOT NULL,          -- SHA-256 of the file: the same file cannot be applied twice
    FileSizeBytes     INT           NOT NULL,
    SheetsRead        INT           NOT NULL,
    RowsInFile        INT           NOT NULL,          -- data rows seen (rows that have a Symbol)
    RowsValid         INT           NOT NULL,          -- rows with a numeric Last
    RowsNoData        INT           NOT NULL,          -- #N/A / blank Last: skipped
    RowsDuplicate     INT           NOT NULL,          -- same Symbol again in another sheet: first valid one kept
    RowsLinked        INT           NOT NULL,          -- matched to ShareCompany -> price written to ShareMarketValue
    RowsUnmatched     INT           NOT NULL,          -- valid data but Symbol not in ShareCompany (kept in ShareMarketData only)
    AccountsEvaluated INT           NOT NULL CONSTRAINT DF_SUB_Acc DEFAULT (0),
    AccountsAction    INT           NOT NULL CONSTRAINT DF_SUB_Act DEFAULT (0),   -- margin below the limit
    MarginLimitPct    DECIMAL(9,4)  NOT NULL,          -- limit applied at that upload (50)
    Notes             NVARCHAR(4000) NULL,
    CONSTRAINT UQ_ShareUploadBatch_Hash UNIQUE (FileHash)
);
GO

/* ---------- 4) every data row of every upload, all columns ---------- */
IF OBJECT_ID(N'dbo.ShareMarketData', N'U') IS NULL
CREATE TABLE dbo.ShareMarketData (
    DataId      BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_ShareMarketData PRIMARY KEY,
    UploadId    INT           NOT NULL CONSTRAINT FK_SMD_Upload REFERENCES dbo.ShareUploadBatch (UploadId),
    SheetName   VARCHAR(60)   NULL,
    Symbol      VARCHAR(30)   NOT NULL,
    ExcelName   VARCHAR(200)  NULL,                    -- "Name" column as written in the Excel (may be empty when the live feed had not loaded it)
    ShareCo     CHAR(100)     NULL,                    -- ShareCompany.Name this row is linked to (NULL = not in ShareCompany)
    LastPx      DECIMAL(24,6) NOT NULL,                -- "Last"  -> ShareMarketValue.SharMktVal
    NetChg      DECIMAL(24,6) NULL,
    PctChng     DECIMAL(24,6) NULL,
    Pct7d       DECIMAL(24,6) NULL,
    Pct30d      DECIMAL(24,6) NULL,
    PctYr       DECIMAL(24,6) NULL,
    Cls30d      DECIMAL(24,6) NULL,
    PrevClose   DECIMAL(24,6) NULL,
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
    ExtraJson   NVARCHAR(2000) NULL                    -- any other labelled column of the sheet, kept as {"header":"value"}
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_SMD_Symbol' AND object_id = OBJECT_ID(N'dbo.ShareMarketData'))
    CREATE INDEX IX_SMD_Symbol ON dbo.ShareMarketData (Symbol, UploadId);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_SMD_Upload' AND object_id = OBJECT_ID(N'dbo.ShareMarketData'))
    CREATE INDEX IX_SMD_Upload ON dbo.ShareMarketData (UploadId);
GO

/* ---------- 5) per upload x account snapshot ---------- */
IF OBJECT_ID(N'dbo.AccountMarginSnapshot', N'U') IS NULL
CREATE TABLE dbo.AccountMarginSnapshot (
    SnapId        BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_AccountMarginSnapshot PRIMARY KEY,
    UploadId      INT           NOT NULL CONSTRAINT FK_AMS_Upload REFERENCES dbo.ShareUploadBatch (UploadId),
    BrCode        INT           NOT NULL,
    AcNo          CHAR(32)      NOT NULL,
    CustName      VARCHAR(100)  NULL,
    SancAmt       DECIMAL(19,4) NULL,                  -- current sanction limit (CoreSanction), else SecurityMaster.SancAmt
    SancSource    VARCHAR(10)   NULL,                  -- CORE / SECMAST
    ShareValue    DECIMAL(19,4) NOT NULL,              -- total market value of the priced share lines
    LtvPct        DECIMAL(19,4) NULL,                  -- Sanction / Share value x 100
    MarginPct     DECIMAL(19,4) NULL,                  -- (Share value - Sanction) / Share value x 100
    Shortfall     DECIMAL(19,4) NULL,                  -- extra share value needed to bring the margin back to the limit
    LinesTotal    INT           NOT NULL,
    LinesPriced   INT           NOT NULL,
    Status        VARCHAR(12)   NOT NULL,              -- OK / ACTION (margin below limit) / NOSANCTION / NOPRICE
    ActionText    NVARCHAR(500) NULL,
    EvaluatedAt   DATETIME      NOT NULL,
    CONSTRAINT UQ_AMS UNIQUE (UploadId, BrCode, AcNo)
);   -- one row per upload and account
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_AMS_Account' AND object_id = OBJECT_ID(N'dbo.AccountMarginSnapshot'))
    CREATE INDEX IX_AMS_Account ON dbo.AccountMarginSnapshot (BrCode, AcNo, UploadId);
GO

/* ---------- 6) per upload x account x share line (belongs to the snapshot with the same UploadId + BrCode + AcNo) ---------- */
IF OBJECT_ID(N'dbo.AccountMarginLine', N'U') IS NULL
CREATE TABLE dbo.AccountMarginLine (
    LineId       BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_AccountMarginLine PRIMARY KEY,
    UploadId     INT           NOT NULL,
    BrCode       INT           NOT NULL,
    AcNo         CHAR(32)      NOT NULL,
    SrNo         INT           NOT NULL,
    ShareCo      CHAR(100)     NOT NULL,
    ShareUnit    INT           NOT NULL,
    EntryRate    DECIMAL(19,4) NULL,                   -- Share Amt per Share as entered in the security entry portal
    EntryTotal   DECIMAL(19,4) NULL,
    EntryDate    DATETIME      NULL,
    AuthStatus   INT           NULL,                   -- 0 pending, 1 authorized
    PriceUsed    DECIMAL(24,6) NULL,
    PriceEffdate DATETIME      NULL,
    MarketValue  DECIMAL(19,4) NULL,
    AllocSanc    DECIMAL(19,4) NULL,                   -- part of the sanction attributed to this line (pro rata to entry value)
    LtvPct       DECIMAL(19,4) NULL,
    MarginPct    DECIMAL(19,4) NULL,
    LineStatus   VARCHAR(12)   NOT NULL                -- OK / ACTION / NOPRICE
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_AML_Account' AND object_id = OBJECT_ID(N'dbo.AccountMarginLine'))
    CREATE INDEX IX_AML_Account ON dbo.AccountMarginLine (BrCode, AcNo, UploadId);
GO
SET NOEXEC OFF;
GO
SELECT N'Tables ready' AS Result, COUNT(*) AS NewTablesPresent FROM sys.tables
WHERE name IN (N'SVSession', N'SVAuditLog', N'ShareUploadBatch', N'ShareMarketData', N'AccountMarginSnapshot', N'AccountMarginLine');   -- expect 6
GO
