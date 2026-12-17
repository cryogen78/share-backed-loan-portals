/* Run in SSMS against LoanShareDB (the database the portal uses). Safe to re-run.
   Creates an append-only history: one row for every ADD, EDIT and AUTHORIZE of a Security Master entry,
   with who did it (code + name) and the exact date/time. */
USE LoanShareDB;
GO
IF OBJECT_ID(N'dbo.SecurityMasterHistory', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.SecurityMasterHistory (
        HistId       BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_SecurityMasterHistory PRIMARY KEY,
        BrCode       INT           NOT NULL,
        AcNo         VARCHAR(32)   NOT NULL,
        Sancdt       DATETIME      NOT NULL,
        SrNo         INT           NOT NULL,
        ShareCo      VARCHAR(100)  NOT NULL,   -- value AFTER the action
        Action       VARCHAR(20)   NOT NULL CONSTRAINT CK_SecMastHist_Action CHECK (Action IN ('ADDED','EDITED','AUTHORIZED','MIGRATED')),
        ShareUnit    INT           NULL,       -- value AFTER the action
        ShareAmt     DECIMAL(19,4) NULL,
        OldShareCo   VARCHAR(100)  NULL,       -- values BEFORE an edit
        OldShareUnit INT           NULL,
        OldShareAmt  DECIMAL(19,4) NULL,
        ActionBy     VARCHAR(30)   NOT NULL,   -- User Code
        ActionByName VARCHAR(100)  NULL,
        ActionAt     DATETIME      NOT NULL CONSTRAINT DF_SecMastHist_ActionAt DEFAULT GETDATE()
    );
    CREATE INDEX IX_SecMastHist_Account ON dbo.SecurityMasterHistory (BrCode, AcNo, HistId);
END;
GO
/* History rows can never be changed or removed through normal SQL. */
IF OBJECT_ID(N'dbo.trg_SecurityMasterHistory_Immutable', N'TR') IS NOT NULL DROP TRIGGER dbo.trg_SecurityMasterHistory_Immutable;
GO
CREATE TRIGGER dbo.trg_SecurityMasterHistory_Immutable ON dbo.SecurityMasterHistory INSTEAD OF UPDATE, DELETE AS
BEGIN
    RAISERROR('SecurityMasterHistory is append-only.', 16, 1);
    ROLLBACK TRANSACTION;
END;
GO
/* One-time backfill so entries made before this update also show a trail.
   Their original maker/checker data is taken from SecurityMaster (migration placeholders such as SYSTEM may appear). */
INSERT dbo.SecurityMasterHistory (BrCode, AcNo, Sancdt, SrNo, ShareCo, Action, ShareUnit, ShareAmt, ActionBy, ActionByName, ActionAt)
SELECT S.BrCode, RTRIM(S.AcNo), S.Sancdt, S.SrNo, RTRIM(S.ShareCo), 'MIGRATED', S.ShareUnit, S.ShareAmt, RTRIM(S.MakerName), 'Existing entry (maker)', S.MakerDate
FROM dbo.SecurityMaster S
WHERE NOT EXISTS (SELECT 1 FROM dbo.SecurityMasterHistory H
                  WHERE H.BrCode=S.BrCode AND H.AcNo=RTRIM(S.AcNo) AND H.SrNo=S.SrNo AND H.Sancdt=S.Sancdt);
GO
INSERT dbo.SecurityMasterHistory (BrCode, AcNo, Sancdt, SrNo, ShareCo, Action, ShareUnit, ShareAmt, ActionBy, ActionByName, ActionAt)
SELECT S.BrCode, RTRIM(S.AcNo), S.Sancdt, S.SrNo, RTRIM(S.ShareCo), 'AUTHORIZED', S.ShareUnit, S.ShareAmt, RTRIM(S.CheckerName), 'Existing entry (checker)', S.CheckerDate
FROM dbo.SecurityMaster S
WHERE S.Status = 1 AND RTRIM(S.CheckerName) NOT IN ('PENDING','')
  AND NOT EXISTS (SELECT 1 FROM dbo.SecurityMasterHistory H
                  WHERE H.BrCode=S.BrCode AND H.AcNo=RTRIM(S.AcNo) AND H.SrNo=S.SrNo AND H.Sancdt=S.Sancdt AND H.Action='AUTHORIZED');
GO
SELECT Action, COUNT(*) AS Rows_ FROM dbo.SecurityMasterHistory GROUP BY Action;
GO
