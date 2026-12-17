/* ==========================================================================================================
   33_checker_delete_notices.sql     Run ONCE in SSMS (administrator), database LoanShareDB. Safe to re-run. SQL Server 2008 R2.
   A checker may DELETE a wrong entry that is waiting for authorization (instead of releasing it to the other checkers) and must give a reason.
   This table keeps the note for the MAKER: who deleted the entry, which entry (account, share co, units, price) and WHY. The maker sees it in the
   portal (banner + "Deleted by a checker" page) until he marks it as read. The deletion itself is also written to SecurityMasterHistory (Action DELETED, with the reason).
   ========================================================================================================== */
USE LoanShareDB;
GO
IF OBJECT_ID(N'dbo.SecurityDeleteNotice', N'U') IS NULL
CREATE TABLE dbo.SecurityDeleteNotice (
    NoticeId       INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_SecurityDeleteNotice PRIMARY KEY,
    CreatedAt      DATETIME      NOT NULL CONSTRAINT DF_SecurityDeleteNotice_At DEFAULT (GETDATE()),
    BrCode         INT           NOT NULL,
    AcNo           VARCHAR(40)   NOT NULL,
    SrNo           INT           NOT NULL,
    ShareCo        VARCHAR(100)  NOT NULL,
    Sancdt         DATETIME      NULL,
    ShareUnit      INT           NULL,
    ShareAmt       DECIMAL(19,4) NULL,
    TotShareAmt    DECIMAL(19,4) NULL,
    MakerCode      VARCHAR(30)   NOT NULL,                  -- the maker who must read the note (UsrCode1)
    DeletedBy      VARCHAR(30)   NOT NULL,                  -- the checker (UsrCode1)
    DeletedByName  VARCHAR(100)  NULL,
    Reason         NVARCHAR(300) NOT NULL,
    SeenAt         DATETIME      NULL,
    SeenBy         VARCHAR(30)   NULL
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_SecurityDeleteNotice_Maker' AND object_id = OBJECT_ID(N'dbo.SecurityDeleteNotice'))
    CREATE INDEX IX_SecurityDeleteNotice_Maker ON dbo.SecurityDeleteNotice (MakerCode, SeenAt, NoticeId);
GO
GRANT SELECT, INSERT, UPDATE ON dbo.SecurityDeleteNotice TO portal_app;      -- UPDATE only to mark a note as read; nobody can DELETE a note
DENY DELETE ON dbo.SecurityDeleteNotice TO portal_app;
GO
SELECT N'SecurityDeleteNotice ready' AS Result, (SELECT COUNT(*) FROM dbo.SecurityDeleteNotice) AS Notes;
GO
