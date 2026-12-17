/* ==========================================================================================================
   20_v2_schema.sql         Sample Co-operative Bank - Share portals, version 2
   Run ONCE in SSMS on server 127.0.0.1,1433, database LoanShareDB, as an administrator (sysadmin / db_owner), AFTER scripts 01-04 of the
   Share Value portal and 01-12 of the Share Security portal. Safe to re-run: everything is created only if missing, nothing is dropped
   or deleted. Written for SQL Server 2008 R2 (no TRY_CONVERT / IIF / CONCAT / THROW / OFFSET).

   What it adds
     ShareCompany            + ListingStatus (LISTED / DELISTED), AddedOn, LastSeen..., DelistedOn, LastPrice, LastPriceAt
     ShareCompanyHistory     every share company ADDED / DELISTED / RELISTED / REMOVED by an upload
     ShareCompanyAlias       old Share Co spellings in existing entries -> the company they mean (so every entry finds its price)
     ShareUploadBatch        + Status (ACTIVE / DELETED), FileType (XLSX / CSV), UploadDay, who/when/why deleted, counts
     ShareUploadFile         the ORIGINAL uploaded file kept as bytes (archive / audit), also after the upload is deleted
     DelistedShareReview     the checker's decision for an entry whose share was delisted (append-only history)
     AccountMarginSnapshot / AccountMarginLine   + delisted-share columns
     vw_SecurityCurrentValue the current value of every share entry in SecurityMaster (for MIS / SQL users)
   ========================================================================================================== */
USE LoanShareDB;
GO
IF OBJECT_ID(N'dbo.ShareCompany', N'U') IS NULL OR OBJECT_ID(N'dbo.SecurityMaster', N'U') IS NULL OR OBJECT_ID(N'dbo.ShareUploadBatch', N'U') IS NULL
   OR OBJECT_ID(N'dbo.AccountMarginSnapshot', N'U') IS NULL OR OBJECT_ID(N'dbo.SecurityMasterHistory', N'U') IS NULL
BEGIN
    RAISERROR('ShareCompany, SecurityMaster, SecurityMasterHistory, ShareUploadBatch or AccountMarginSnapshot is missing. Run the earlier scripts first (Share Security 01-12, Share Value 01-04).', 16, 1);
    SET NOEXEC ON;
END;
GO

/* ---------- 1) ShareCompany: listed / delisted ---------- */
IF COL_LENGTH(N'dbo.ShareCompany', N'ListingStatus') IS NULL
    ALTER TABLE dbo.ShareCompany ADD ListingStatus VARCHAR(10) NOT NULL CONSTRAINT DF_ShareCompany_ListingStatus DEFAULT ('LISTED');
GO
IF COL_LENGTH(N'dbo.ShareCompany', N'AddedOn')            IS NULL ALTER TABLE dbo.ShareCompany ADD AddedOn DATETIME NULL;
IF COL_LENGTH(N'dbo.ShareCompany', N'AddedByUploadId')    IS NULL ALTER TABLE dbo.ShareCompany ADD AddedByUploadId INT NULL;
IF COL_LENGTH(N'dbo.ShareCompany', N'LastSeenUploadId')   IS NULL ALTER TABLE dbo.ShareCompany ADD LastSeenUploadId INT NULL;
IF COL_LENGTH(N'dbo.ShareCompany', N'LastSeenAt')         IS NULL ALTER TABLE dbo.ShareCompany ADD LastSeenAt DATETIME NULL;
IF COL_LENGTH(N'dbo.ShareCompany', N'DelistedOn')         IS NULL ALTER TABLE dbo.ShareCompany ADD DelistedOn DATETIME NULL;
IF COL_LENGTH(N'dbo.ShareCompany', N'DelistedByUploadId') IS NULL ALTER TABLE dbo.ShareCompany ADD DelistedByUploadId INT NULL;
IF COL_LENGTH(N'dbo.ShareCompany', N'LastPrice')          IS NULL ALTER TABLE dbo.ShareCompany ADD LastPrice DECIMAL(24,6) NULL;
IF COL_LENGTH(N'dbo.ShareCompany', N'LastPriceAt')        IS NULL ALTER TABLE dbo.ShareCompany ADD LastPriceAt DATETIME NULL;
GO
IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_ShareCompany_ListingStatus' AND parent_object_id = OBJECT_ID(N'dbo.ShareCompany'))
    ALTER TABLE dbo.ShareCompany ADD CONSTRAINT CK_ShareCompany_ListingStatus CHECK (ListingStatus IN ('LISTED', 'DELISTED'));
GO
/* Start from the prices already stored: LastPrice / LastPriceAt = the latest company price in ShareMarketValue (SrNo = 0, ShareUnit = 0). */
UPDATE C SET LastPrice = P.SharMktVal, LastPriceAt = P.Effdate
FROM dbo.ShareCompany C
CROSS APPLY (SELECT TOP 1 V.SharMktVal, V.Effdate FROM dbo.ShareMarketValue V WHERE V.SrNo = 0 AND V.ShareUnit = 0 AND V.ShareCo = C.Name ORDER BY V.Effdate DESC) P
WHERE C.LastPrice IS NULL;
GO

/* ---------- 2) company history + aliases ---------- */
IF OBJECT_ID(N'dbo.ShareCompanyHistory', N'U') IS NULL
CREATE TABLE dbo.ShareCompanyHistory (
    HistId    BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_ShareCompanyHistory PRIMARY KEY,
    UploadId  INT           NULL,
    Symbol    VARCHAR(30)   NOT NULL,
    Name      VARCHAR(200)  NOT NULL,
    Event     VARCHAR(12)   NOT NULL CONSTRAINT CK_ShareCompanyHistory_Event CHECK (Event IN ('ADDED', 'DELISTED', 'RELISTED', 'REMOVED')),
    EventAt   DATETIME      NOT NULL,
    LastPrice DECIMAL(24,6) NULL,
    Note      NVARCHAR(300) NULL
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ShareCompanyHistory_Upload' AND object_id = OBJECT_ID(N'dbo.ShareCompanyHistory'))
    CREATE INDEX IX_ShareCompanyHistory_Upload ON dbo.ShareCompanyHistory (UploadId, HistId);
GO
IF OBJECT_ID(N'dbo.ShareCompanyAlias', N'U') IS NULL
CREATE TABLE dbo.ShareCompanyAlias (
    AliasName   CHAR(100)    NOT NULL CONSTRAINT PK_ShareCompanyAlias PRIMARY KEY,   -- the Share Co text as it is written in older entries
    CompanyName CHAR(100)    NOT NULL,                                               -- ShareCompany.Name it means
    Source      VARCHAR(10)  NOT NULL CONSTRAINT DF_ShareCompanyAlias_Source DEFAULT ('AUTO'),
    CreatedAt   DATETIME     NOT NULL CONSTRAINT DF_ShareCompanyAlias_CreatedAt DEFAULT (GETDATE()),
    CreatedBy   VARCHAR(30)  NULL
);
GO

/* ---------- 3) uploads: status, file type, day, deletion details, archive of the original file ---------- */
IF COL_LENGTH(N'dbo.ShareUploadBatch', N'Status') IS NULL
    ALTER TABLE dbo.ShareUploadBatch ADD Status VARCHAR(10) NOT NULL CONSTRAINT DF_ShareUploadBatch_Status DEFAULT ('ACTIVE');
GO
IF COL_LENGTH(N'dbo.ShareUploadBatch', N'FileType')          IS NULL ALTER TABLE dbo.ShareUploadBatch ADD FileType VARCHAR(5) NULL;
IF COL_LENGTH(N'dbo.ShareUploadBatch', N'UploadDay')         IS NULL ALTER TABLE dbo.ShareUploadBatch ADD UploadDay DATE NULL;
IF COL_LENGTH(N'dbo.ShareUploadBatch', N'DeletedAt')         IS NULL ALTER TABLE dbo.ShareUploadBatch ADD DeletedAt DATETIME NULL;
IF COL_LENGTH(N'dbo.ShareUploadBatch', N'DeletedBy')         IS NULL ALTER TABLE dbo.ShareUploadBatch ADD DeletedBy VARCHAR(30) NULL;
IF COL_LENGTH(N'dbo.ShareUploadBatch', N'DeletedByName')     IS NULL ALTER TABLE dbo.ShareUploadBatch ADD DeletedByName VARCHAR(100) NULL;
IF COL_LENGTH(N'dbo.ShareUploadBatch', N'DeleteReason')      IS NULL ALTER TABLE dbo.ShareUploadBatch ADD DeleteReason NVARCHAR(300) NULL;
IF COL_LENGTH(N'dbo.ShareUploadBatch', N'CompaniesAdded')    IS NULL ALTER TABLE dbo.ShareUploadBatch ADD CompaniesAdded INT NULL;
IF COL_LENGTH(N'dbo.ShareUploadBatch', N'CompaniesDelisted') IS NULL ALTER TABLE dbo.ShareUploadBatch ADD CompaniesDelisted INT NULL;
IF COL_LENGTH(N'dbo.ShareUploadBatch', N'EntriesRepriced')   IS NULL ALTER TABLE dbo.ShareUploadBatch ADD EntriesRepriced INT NULL;
GO
IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = N'CK_ShareUploadBatch_Status' AND parent_object_id = OBJECT_ID(N'dbo.ShareUploadBatch'))
    ALTER TABLE dbo.ShareUploadBatch ADD CONSTRAINT CK_ShareUploadBatch_Status CHECK (Status IN ('ACTIVE', 'DELETED'));
GO
UPDATE dbo.ShareUploadBatch SET UploadDay = CONVERT(date, UploadedAt) WHERE UploadDay IS NULL;
UPDATE dbo.ShareUploadBatch SET FileType = CASE WHEN FileName LIKE N'%.csv' THEN 'CSV' ELSE 'XLSX' END WHERE FileType IS NULL;
GO
/* A deleted upload keeps its row (archive), so the same file may be uploaded again later: the "one active copy" rule is enforced by the portal
   (inside a lock), not by a unique constraint. */
IF EXISTS (SELECT 1 FROM sys.key_constraints WHERE name = N'UQ_ShareUploadBatch_Hash' AND parent_object_id = OBJECT_ID(N'dbo.ShareUploadBatch'))
    ALTER TABLE dbo.ShareUploadBatch DROP CONSTRAINT UQ_ShareUploadBatch_Hash;
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ShareUploadBatch_Day' AND object_id = OBJECT_ID(N'dbo.ShareUploadBatch'))
    CREATE INDEX IX_ShareUploadBatch_Day ON dbo.ShareUploadBatch (UploadDay, Status);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_ShareUploadBatch_Hash' AND object_id = OBJECT_ID(N'dbo.ShareUploadBatch'))
    CREATE INDEX IX_ShareUploadBatch_Hash ON dbo.ShareUploadBatch (FileHash, Status);
GO
IF OBJECT_ID(N'dbo.ShareUploadFile', N'U') IS NULL
CREATE TABLE dbo.ShareUploadFile (
    UploadId      INT            NOT NULL CONSTRAINT PK_ShareUploadFile PRIMARY KEY CONSTRAINT FK_ShareUploadFile_Upload REFERENCES dbo.ShareUploadBatch (UploadId),
    FileName      NVARCHAR(260)  NOT NULL,
    FileType      VARCHAR(5)     NOT NULL,
    FileSizeBytes INT            NOT NULL,
    FileHash      CHAR(64)       NOT NULL,
    FileBytes     VARBINARY(MAX) NOT NULL,            -- the file exactly as uploaded
    StoredAt      DATETIME       NOT NULL CONSTRAINT DF_ShareUploadFile_StoredAt DEFAULT (GETDATE())
);
GO

/* ---------- 4) snapshots: delisted shares are shown (last recorded value) but not counted ---------- */
IF COL_LENGTH(N'dbo.AccountMarginSnapshot', N'DelistedLines') IS NULL ALTER TABLE dbo.AccountMarginSnapshot ADD DelistedLines INT NULL;
IF COL_LENGTH(N'dbo.AccountMarginSnapshot', N'DelistedValue') IS NULL ALTER TABLE dbo.AccountMarginSnapshot ADD DelistedValue DECIMAL(19,4) NULL;
IF COL_LENGTH(N'dbo.AccountMarginLine', N'LastRecordedValue') IS NULL ALTER TABLE dbo.AccountMarginLine ADD LastRecordedValue DECIMAL(19,4) NULL;
GO

/* ---------- 5) checker decisions about delisted shares (append-only: the newest row of a line is its current decision) ---------- */
IF OBJECT_ID(N'dbo.DelistedShareReview', N'U') IS NULL
CREATE TABLE dbo.DelistedShareReview (
    ReviewId      BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_DelistedShareReview PRIMARY KEY,
    BrCode        INT           NOT NULL,
    AcNo          CHAR(32)      NOT NULL,
    SrNo          INT           NOT NULL,
    ShareCo       VARCHAR(100)  NOT NULL,
    Decision      VARCHAR(16)   NOT NULL CONSTRAINT CK_DelistedShareReview_Decision CHECK (Decision IN ('UNDER_REVIEW', 'REPLACE_SHARE', 'RECOVER_LOAN', 'KEEP_EXCLUDED', 'DELETE_ENTRY')),
    Note          NVARCHAR(300) NULL,
    DecidedBy     VARCHAR(30)   NOT NULL,
    DecidedByName VARCHAR(100)  NULL,
    DecidedAt     DATETIME      NOT NULL CONSTRAINT DF_DelistedShareReview_At DEFAULT (GETDATE())
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_DelistedShareReview_Line' AND object_id = OBJECT_ID(N'dbo.DelistedShareReview'))
    CREATE INDEX IX_DelistedShareReview_Line ON dbo.DelistedShareReview (BrCode, AcNo, SrNo, ReviewId);
GO

/* ---------- 6) speed: the checker queue and account lookups ---------- */
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_SecurityMaster_Status' AND object_id = OBJECT_ID(N'dbo.SecurityMaster'))
    CREATE INDEX IX_SecurityMaster_Status ON dbo.SecurityMaster (Status, BrCode) INCLUDE (AcNo, SrNo, ShareCo, Sancdt);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_AMS_Upload' AND object_id = OBJECT_ID(N'dbo.AccountMarginSnapshot'))
    CREATE INDEX IX_AMS_Upload ON dbo.AccountMarginSnapshot (UploadId, Status);
GO

/* ---------- 7) view: the CURRENT value of every share entry (newest row per Sr + Share Co), for MIS / SQL users ---------- */
IF OBJECT_ID(N'dbo.vw_SecurityCurrentValue', N'V') IS NOT NULL DROP VIEW dbo.vw_SecurityCurrentValue;
GO
CREATE VIEW dbo.vw_SecurityCurrentValue AS
SELECT L.BrCode, L.AcNo, L.SrNo, RTRIM(L.ShareCo) AS ShareCo, L.ShareUnit, L.ShareAmt AS PricePerShare, L.TotShareAmt AS TotalValue,
       L.TotShareAmtEffDate AS ValuedOn, L.Sancdt, L.Status, RTRIM(L.MakerName) AS MadeBy, RTRIM(L.CheckerName) AS AuthorizedBy,
       C.ListingStatus, C.LastPrice, C.LastPriceAt
FROM (SELECT S.*, ROW_NUMBER() OVER (PARTITION BY S.BrCode, S.AcNo, S.SrNo, S.ShareCo ORDER BY S.Sancdt DESC) AS rn FROM dbo.SecurityMaster S) L
LEFT JOIN dbo.ShareCompany C ON C.Name = L.ShareCo
WHERE L.rn = 1;
GO
SET NOEXEC OFF;
GO
SELECT N'v2 schema ready' AS Result,
       (SELECT COUNT(*) FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.ShareCompany') AND name IN (N'ListingStatus', N'LastPrice', N'DelistedOn')) AS ShareCompanyColumns_expect_3,
       (SELECT COUNT(*) FROM sys.tables WHERE name IN (N'ShareCompanyHistory', N'ShareCompanyAlias', N'ShareUploadFile', N'DelistedShareReview')) AS NewTables_expect_4,
       (SELECT COUNT(*) FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.ShareUploadBatch') AND name IN (N'Status', N'FileType', N'UploadDay', N'DeletedAt')) AS UploadColumns_expect_4;
GO
