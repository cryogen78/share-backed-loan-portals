/* ============================================================
   LoanShareDB - consolidated non-destructive setup
   Includes branch-linked user master and company master data.
   Does not drop tables or delete existing data.
   ============================================================ */

USE master;
GO
IF DB_ID(N'LoanShareDB') IS NULL
    CREATE DATABASE LoanShareDB;
GO
USE LoanShareDB;
GO

/* TABLE 1: BALANCE FETCHING DATA */
IF OBJECT_ID(N'dbo.BalanceFetchingData', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.BalanceFetchingData
    (
        BrCode INT NOT NULL,
        AcNo CHAR(32) NOT NULL,
        BalDate DATETIME NOT NULL,
        BalOs DECIMAL(19,4) NOT NULL,
        CONSTRAINT PK_BalanceFetchingData PRIMARY KEY (BrCode, AcNo, BalDate)
    );
END;
GO

/* TABLE 2: SECURITY MASTER */
IF OBJECT_ID(N'dbo.SecurityMaster', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.SecurityMaster
    (
        BrCode INT NOT NULL,
        AcNo CHAR(32) NOT NULL,
        Sancdt DATETIME NOT NULL,
        SancAmt DECIMAL(19,4) NULL,
        SrNo INT NOT NULL,
        ShareCo CHAR(100) NOT NULL,
        ShareUnit INT NOT NULL,
        ShareAmt DECIMAL(19,4) NULL,
        MakerName CHAR(30) NOT NULL,
        MakerDate DATETIME NOT NULL,
        CheckerName CHAR(30) NOT NULL,
        CheckerDate DATETIME NOT NULL,
        Status INT NOT NULL CONSTRAINT DF_SecurityMaster_Status DEFAULT (0),
        ModifiedBy CHAR(30) NOT NULL,
        ModifiedDate DATETIME NOT NULL,
        CONSTRAINT PK_SecurityMaster PRIMARY KEY (BrCode, AcNo, Sancdt, SrNo, ShareCo),
        CONSTRAINT CK_SecurityMaster_Status CHECK (Status IN (0,1))
    );
END;
GO

/* Add maker/checker columns to an older existing SecurityMaster if missing.
   Historical rows get migration placeholders; these are not original audit timestamps. */
IF COL_LENGTH(N'dbo.SecurityMaster', N'MakerName') IS NULL
    ALTER TABLE dbo.SecurityMaster ADD MakerName CHAR(30) NULL;
GO
UPDATE dbo.SecurityMaster SET MakerName = 'SYSTEM' WHERE MakerName IS NULL;
GO
ALTER TABLE dbo.SecurityMaster ALTER COLUMN MakerName CHAR(30) NOT NULL;
GO

IF COL_LENGTH(N'dbo.SecurityMaster', N'MakerDate') IS NULL
    ALTER TABLE dbo.SecurityMaster ADD MakerDate DATETIME NULL;
GO
UPDATE dbo.SecurityMaster SET MakerDate = GETDATE() WHERE MakerDate IS NULL;
GO
ALTER TABLE dbo.SecurityMaster ALTER COLUMN MakerDate DATETIME NOT NULL;
GO

IF COL_LENGTH(N'dbo.SecurityMaster', N'CheckerName') IS NULL
    ALTER TABLE dbo.SecurityMaster ADD CheckerName CHAR(30) NULL;
GO
UPDATE dbo.SecurityMaster SET CheckerName = 'PENDING' WHERE CheckerName IS NULL;
GO
ALTER TABLE dbo.SecurityMaster ALTER COLUMN CheckerName CHAR(30) NOT NULL;
GO

IF COL_LENGTH(N'dbo.SecurityMaster', N'CheckerDate') IS NULL
    ALTER TABLE dbo.SecurityMaster ADD CheckerDate DATETIME NULL;
GO
UPDATE dbo.SecurityMaster SET CheckerDate = GETDATE() WHERE CheckerDate IS NULL;
GO
ALTER TABLE dbo.SecurityMaster ALTER COLUMN CheckerDate DATETIME NOT NULL;
GO

IF COL_LENGTH(N'dbo.SecurityMaster', N'Status') IS NULL
    ALTER TABLE dbo.SecurityMaster ADD Status INT NULL;
GO
UPDATE dbo.SecurityMaster SET Status = 0 WHERE Status IS NULL;
GO
ALTER TABLE dbo.SecurityMaster ALTER COLUMN Status INT NOT NULL;
GO

IF COL_LENGTH(N'dbo.SecurityMaster', N'ModifiedBy') IS NULL
    ALTER TABLE dbo.SecurityMaster ADD ModifiedBy CHAR(30) NULL;
GO
UPDATE dbo.SecurityMaster SET ModifiedBy = 'SYSTEM' WHERE ModifiedBy IS NULL;
GO
ALTER TABLE dbo.SecurityMaster ALTER COLUMN ModifiedBy CHAR(30) NOT NULL;
GO

IF COL_LENGTH(N'dbo.SecurityMaster', N'ModifiedDate') IS NULL
    ALTER TABLE dbo.SecurityMaster ADD ModifiedDate DATETIME NULL;
GO
UPDATE dbo.SecurityMaster SET ModifiedDate = GETDATE() WHERE ModifiedDate IS NULL;
GO
ALTER TABLE dbo.SecurityMaster ALTER COLUMN ModifiedDate DATETIME NOT NULL;
GO

IF NOT EXISTS
(
    SELECT 1 FROM sys.default_constraints d
    JOIN sys.columns c ON c.object_id=d.parent_object_id AND c.column_id=d.parent_column_id
    WHERE d.parent_object_id=OBJECT_ID(N'dbo.SecurityMaster') AND c.name=N'Status'
)
    ALTER TABLE dbo.SecurityMaster ADD CONSTRAINT DF_SecurityMaster_Status DEFAULT (0) FOR Status;
GO

IF NOT EXISTS
(
    SELECT 1 FROM sys.check_constraints
    WHERE parent_object_id=OBJECT_ID(N'dbo.SecurityMaster')
      AND name=N'CK_SecurityMaster_Status'
)
    ALTER TABLE dbo.SecurityMaster ADD CONSTRAINT CK_SecurityMaster_Status CHECK (Status IN (0,1));
GO

/* TABLE 3: SHARE MARKET VALUE */
IF OBJECT_ID(N'dbo.ShareMarketValue', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.ShareMarketValue
    (
        SrNo INT NOT NULL,
        ShareCo CHAR(100) NOT NULL,
        ShareUnit INT NOT NULL,
        Effdate DATETIME NOT NULL,
        SharMktVal DECIMAL(19,4) NOT NULL,
        CONSTRAINT PK_ShareMarketValue PRIMARY KEY (SrNo, ShareCo, ShareUnit, Effdate),
        CONSTRAINT CK_ShareMarketValue_Value CHECK (SharMktVal >= 0),
        CONSTRAINT CK_ShareMarketValue_Unit CHECK (ShareUnit >= 0)
    );
END;
GO

/* TABLE 4: BRANCH MASTER
   BrCode is the single-column parent key for branch relationships.
   Branches are collected from both existing data and supplied user data below. */
IF OBJECT_ID(N'dbo.BranchMaster', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.BranchMaster
    (
        BrCode INT NOT NULL CONSTRAINT PK_BranchMaster PRIMARY KEY
    );
END;
GO

/* Seed branch codes from existing records; this does not change existing data. */
INSERT INTO dbo.BranchMaster (BrCode)
SELECT X.BrCode
FROM
(
    SELECT BrCode FROM dbo.BalanceFetchingData
    UNION
    SELECT BrCode FROM dbo.SecurityMaster
) AS X
WHERE NOT EXISTS
(
    SELECT 1 FROM dbo.BranchMaster B WHERE B.BrCode=X.BrCode
);
GO

/* TABLE 5: USER / EMPLOYEE MASTER
   Composite primary key: (UsrCode1, UsrBrCode).
   UsrBrCode references BranchMaster.BrCode.
   The second CodeDesc in the supplied data is named StatusDesc to avoid duplicate column names. */
IF OBJECT_ID(N'dbo.UserMaster', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.UserMaster
    (
        UsrCode1 VARCHAR(20) NOT NULL,
        UsrName VARCHAR(100) NOT NULL,
        UsrBrCode INT NOT NULL,
        GrpCd INT NOT NULL,
        CodeDesc VARCHAR(100) NOT NULL,
        Status INT NOT NULL,
        StatusDesc VARCHAR(30) NOT NULL,
        PasswordHash NVARCHAR(255) NULL,
        PasswordUpdatedAt DATETIME2(0) NULL,
        MustResetPassword BIT NOT NULL CONSTRAINT DF_UserMaster_MustResetPassword DEFAULT (1),
        CONSTRAINT PK_UserMaster PRIMARY KEY (UsrCode1, UsrBrCode)
    );
END;
GO

/* Add secure password-management columns to an existing UserMaster.
   PasswordHash stores only a salted password hash generated by the portal.
   Existing users are required to set/reset their password on first login. */
IF COL_LENGTH(N'dbo.UserMaster', N'PasswordHash') IS NULL
    ALTER TABLE dbo.UserMaster ADD PasswordHash NVARCHAR(255) NULL;
GO

IF COL_LENGTH(N'dbo.UserMaster', N'PasswordUpdatedAt') IS NULL
    ALTER TABLE dbo.UserMaster ADD PasswordUpdatedAt DATETIME2(0) NULL;
GO

IF COL_LENGTH(N'dbo.UserMaster', N'MustResetPassword') IS NULL
    ALTER TABLE dbo.UserMaster ADD MustResetPassword BIT NOT NULL
        CONSTRAINT DF_UserMaster_MustResetPassword DEFAULT (1) WITH VALUES;
GO

IF NOT EXISTS
(
    SELECT 1 FROM sys.default_constraints d
    JOIN sys.columns c ON c.object_id=d.parent_object_id AND c.column_id=d.parent_column_id
    WHERE d.parent_object_id=OBJECT_ID(N'dbo.UserMaster') AND c.name=N'MustResetPassword'
)
    ALTER TABLE dbo.UserMaster ADD CONSTRAINT DF_UserMaster_MustResetPassword DEFAULT (1) FOR MustResetPassword;
GO

/* TABLE 6: SHARE COMPANY MASTER */
IF OBJECT_ID(N'dbo.ShareCompany', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.ShareCompany
    (
        Symbol VARCHAR(30) NOT NULL,
        Name VARCHAR(200) NOT NULL,
        CONSTRAINT PK_ShareCompany PRIMARY KEY (Symbol, Name)
    );
END;
GO



/* USER DATA: insert missing (UsrCode1, UsrBrCode) records only */
INSERT INTO dbo.UserMaster
    (UsrCode1, UsrName, UsrBrCode, GrpCd, CodeDesc, Status, StatusDesc)
SELECT V.UsrCode1, V.UsrName, V.UsrBrCode, V.GrpCd,
       V.CodeDesc, V.Status, V.StatusDesc
FROM
(
    VALUES
        (N'AAJ0151', N'ASHISH AMARKANT JHA', 99, 90, N'E.D.P. STAFF', 1, N'OPERATIVE'),
        (N'AAR0334', N'ASAWARI MANDAR   NALAWADE', 10, 2, N'SENIOR CLERK AT   BRANCH', 1, N'OPERATIVE'),
        (N'AEM5403', N'ADITYA EKNATH   MUNGEKAR', 1, 1, N'CLERK AT BRANCH', 1, N'OPERATIVE'),
        (N'AGM0271', N'ASHOK GIRISH MISHRA', 99, 42, N'SR. CLERK AT CPS', 1, N'OPERATIVE'),
        (N'AKK0255', N'ASHISH KESHAV KHADE', 99, 23, N'HO OFFICER', 1, N'OPERATIVE'),
        (N'AMK0239', N'ANUJA MANIK KHOLLAM', 99, 22, N'SR. CLERK AT HEAD   OFFICE', 1, N'OPERATIVE'),
        (N'ASG5389', N'AKASH SANOJ GUPTA', 9, 1, N'CLERK AT BRANCH', 1, N'OPERATIVE'),
        (N'ASK0143', N'ARVIND SAHEBLAL   KANOJIA', 5, 2, N'SENIOR CLERK AT   BRANCH', 1, N'OPERATIVE'),
        (N'ATMENTRY', N'SYSTEM GEN ATM ENTRY', 99, 20, N'ATM ENTRY', 1, N'OPERATIVE'),
        (N'AUD4011', N'AUDITOR-CUNCURRENT-BR-01', 99, 7, N'Auditor', 1, N'OPERATIVE'),
        (N'AUD4013', N'AUDITOR-CUNCURRENT-BR-01', 1, 7, N'Auditor', 1, N'OPERATIVE'),
        (N'AUD4021', N'AUDITOR-CUNCURRENT-BR-02', 2, 7, N'Auditor', 1, N'OPERATIVE'),
        (N'AUD4031', N'AUDITOR-CUNCURRENT-BR-03', 3, 7, N'Auditor', 1, N'OPERATIVE'),
        (N'AUD4032', N'AUDITOR-CUNCURRENT-BR-03', 3, 7, N'Auditor', 1, N'OPERATIVE'),
        (N'AUD4041', N'AUDITOR-CUNCURRENT-BR-04', 13, 7, N'Auditor', 1, N'OPERATIVE'),
        (N'AUD4043', N'AUDITOR-CUNCURRENT-BR-04', 4, 7, N'Auditor', 1, N'OPERATIVE'),
        (N'AUD4051', N'AUDITOR-CUNCURRENT-BR-05', 13, 7, N'Auditor', 1, N'OPERATIVE'),
        (N'AUD4052', N'AUDITOR-CUNCURRENT-BR-05', 5, 7, N'Auditor', 1, N'OPERATIVE'),
        (N'AUD4053', N'AUDITOR-CUNCURRENT-BR-05', 5, 7, N'Auditor', 1, N'OPERATIVE'),
        (N'AUD4062', N'AUDITOR-CUNCURRENT-BR-06', 6, 7, N'Auditor', 1, N'OPERATIVE'),
        (N'AUD4063', N'AUDITOR-CUNCURRENT-BR-06', 6, 7, N'Auditor', 1, N'OPERATIVE'),
        (N'AUD4071', N'AUDITOR-CUNCURRENT-BR-07', 9, 7, N'Auditor', 1, N'OPERATIVE'),
        (N'AUD4072', N'AUDITOR-CUNCURRENT-BR-07', 6, 7, N'Auditor', 1, N'OPERATIVE'),
        (N'AUD4073', N'AUDITOR-CUNCURRENT-BR-07', 6, 7, N'Auditor', 1, N'OPERATIVE'),
        (N'AUD4082', N'AUDITOR-CUNCURRENT-BR-08', 8, 7, N'Auditor', 1, N'OPERATIVE'),
        (N'AUD4083', N'AUDITOR-CUNCURRENT-BR-08', 8, 7, N'Auditor', 1, N'OPERATIVE'),
        (N'AUD4091', N'AUDITOR-CUNCURRENT-BR-09', 9, 7, N'Auditor', 1, N'OPERATIVE'),
        (N'AUD4101', N'AUDITOR-CUNCURRENT-BR-10', 10, 7, N'Auditor', 1, N'OPERATIVE'),
        (N'AUD4111', N'AUDITOR-CUNCURRENT-BR-11', 11, 7, N'Auditor', 1, N'OPERATIVE'),
        (N'AUD4112', N'AUDITOR-CUNCURRENT-BR-11', 11, 7, N'Auditor', 1, N'OPERATIVE'),
        (N'AUD4121', N'AUDITOR-CUNCURRENT-BR-12', 12, 7, N'Auditor', 1, N'OPERATIVE'),
        (N'AUD4122', N'AUDITOR-CUNCURRENT-BR-12', 10, 7, N'Auditor', 1, N'OPERATIVE'),
        (N'AUD4131', N'AUDITOR-CUNCURRENT-BR-13', 13, 7, N'Auditor', 1, N'OPERATIVE'),
        (N'AUD4132', N'AUDITOR-CUNCURRENT-BR-13', 13, 7, N'Auditor', 1, N'OPERATIVE'),
        (N'AUD4133', N'AUDITOR-CUNCURRENT-BR-13', 13, 7, N'Auditor', 1, N'OPERATIVE'),
        (N'AUD4991', N'AUDITOR-CUNCURRENT-BR-99', 99, 7, N'Auditor', 1, N'OPERATIVE'),
        (N'AUD4993', N'AUDITOR-CUNCURRENT-BR-99', 99, 7, N'Auditor', 1, N'OPERATIVE'),
        (N'AUD4994', N'AUDITOR-STATUTORY', 99, 7, N'Auditor', 1, N'OPERATIVE'),
        (N'AUD4995', N'AUDITOR-STATUTORY', 99, 7, N'Auditor', 1, N'OPERATIVE'),
        (N'AUD4996', N'AUDITOR-STATUTORY', 99, 7, N'Auditor', 1, N'OPERATIVE'),
        (N'AUD4998', N'AUDITOR-STATUTORY', 2, 7, N'Auditor', 1, N'OPERATIVE'),
        (N'AUD4999', N'AUDITOR-STATUTORY', 99, 7, N'Auditor', 1, N'OPERATIVE'),
        (N'AUD5329', N'AUDITOR-STATUTORY', 99, 7, N'Auditor', 1, N'OPERATIVE'),
        (N'AVA0203', N'ALPITA VIKAS AGWEKAR', 99, 23, N'HO OFFICER', 1, N'OPERATIVE'),
        (N'BCG5399', N'BHOOMIKA CHARUDUTTA   GHARAT', 5, 1, N'CLERK AT BRANCH', 1, N'OPERATIVE'),
        (N'CCM0195', N'CHAMISHA HARI NAIR', 12, 3, N'OFFICER AT BRANCH', 1, N'OPERATIVE'),
        (N'CENTUSR', N'INFRASOFT CENT USER', 99, 90, N'E.D.P. STAFF', 1, N'OPERATIVE'),
        (N'CHP0114', N'CHAITANYA HARERAM   PAWAR', 1, 4, N'ASST. MANAGER AT   BRANCH', 1, N'OPERATIVE'),
        (N'CRB0176', N'CHETANA RAJESH BHATT', 7, 5, N'MANAGER AT BRANCH', 1, N'OPERATIVE'),
        (N'CRY0262', N'CHHAYA SHESHNATH   YADAV', 2, 2, N'SENIOR CLERK AT   BRANCH', 1, N'OPERATIVE'),
        (N'CSK0079', N'CHANDRAKANT SITARAM   KARBELE', 99, 90, N'E.D.P. STAFF', 1, N'OPERATIVE'),
        (N'CSS0200', N'CHETAN SHRIKRISHNA   SHIRODKAR', 99, 24, N'ASST. MANAGER AT HEAD   OFFICE', 1, N'OPERATIVE'),
        (N'CSS5390', N'CHAITANYA SHIRISH   SALVI', 5, 1, N'CLERK AT BRANCH', 1, N'OPERATIVE'),
        (N'DBJ0294', N'DEEPAK BALKRISHNA   JADHAV', 99, 22, N'SR. CLERK AT HEAD   OFFICE', 1, N'OPERATIVE'),
        (N'DCT0202', N'DEEPAK CHANDRAKANT   THORAT', 99, 23, N'HO OFFICER', 1, N'OPERATIVE'),
        (N'DGK5401', N'DEVENDRA GANESH   KULKARNI', 4, 1, N'CLERK AT BRANCH', 1, N'OPERATIVE'),
        (N'DGR0257', N'DARSHANA GANESH   RATHWAD', 99, 21, N'CLERK AT HEAD OFFICE', 1, N'OPERATIVE'),
        (N'DMC0288', N'DIVYA MANOHAR   CHEMBURKAR', 10, 2, N'SENIOR CLERK AT   BRANCH', 1, N'OPERATIVE'),
        (N'DYB0249', N'SHUBHRA SUBHASH TELI', 3, 3, N'OFFICER AT BRANCH', 1, N'OPERATIVE'),
        (N'GBJ0207', N'GIRISH BALKRISHNA   JOSHI', 99, 90, N'E.D.P. STAFF', 1, N'OPERATIVE'),
        (N'GBP0259', N'GAURAJA NIKHIL   KULKARNI', 2, 2, N'SENIOR CLERK AT   BRANCH', 1, N'OPERATIVE'),
        (N'GGD0172', N'GORAKSHNATH GOPINATH   DHANAPUNE', 99, 23, N'HO OFFICER', 1, N'OPERATIVE'),
        (N'GKY0206', N'GANGARAM KOMAL YADAV', 99, 23, N'HO OFFICER', 1, N'OPERATIVE'),
        (N'HBC0252', N'HARSHADA NILESH BAGWE', 1, 1, N'CLERK AT BRANCH', 1, N'OPERATIVE'),
        (N'HHM0280', N'HITESH HASHINANS   MANDHARE', 6, 2, N'SENIOR CLERK AT   BRANCH', 1, N'OPERATIVE'),
        (N'HMC', N'HINAL MAHESH   CHUDASAMA', 6, 1, N'CLERK AT BRANCH', 1, N'OPERATIVE'),
        (N'HMG0321', N'HITESHKUMAR MARUTI   GAIKWAD', 2, 2, N'SENIOR CLERK AT   BRANCH', 1, N'OPERATIVE'),
        (N'HPG0315', N'HARSHAL PRAKASH   GOPALE', 99, 21, N'CLERK AT HEAD OFFICE', 1, N'OPERATIVE'),
        (N'HVB5352', N'HEMAL VIVEK BHATTE', 3, 1, N'CLERK AT BRANCH', 1, N'OPERATIVE'),
        (N'JBK0312', N'JYOTI BALASAHEB   KHATAKE', 8, 2, N'SENIOR CLERK AT   BRANCH', 1, N'OPERATIVE'),
        (N'JBP0349', N'JITENDRA BAJRANG   PADALE', 99, 90, N'E.D.P. STAFF', 1, N'OPERATIVE'),
        (N'JKY0228', N'JAYESH KRISHNAMENON   YADAV', 1, 3, N'OFFICER AT BRANCH', 1, N'OPERATIVE'),
        (N'KAD0108', N'KINNARI AMIT DESAI', 3, 3, N'OFFICER AT BRANCH', 1, N'OPERATIVE'),
        (N'KKS0342', N'KOMAL KISHOREKUMAR   SHEJWAL', 3, 2, N'SENIOR CLERK AT   BRANCH', 1, N'OPERATIVE'),
        (N'KMK0289', N'KALPANA MAHADEV   KUMBHAR', 4, 2, N'SENIOR CLERK AT   BRANCH', 1, N'OPERATIVE'),
        (N'KNS0091', N'KISHOR NAVASHA   SHANWAR', 8, 5, N'MANAGER AT BRANCH', 1, N'OPERATIVE'),
        (N'KOY5396', N'KASHMIRA OMKAR   YELEKAR', 12, 1, N'CLERK AT BRANCH', 1, N'OPERATIVE'),
        (N'KRB', N'KHUSHI RAJESH BARU', 2, 1, N'CLERK AT BRANCH', 1, N'OPERATIVE'),
        (N'LVZ0171', N'LAXMI VIJAY ZORE', 5, 5, N'MANAGER AT BRANCH', 1, N'OPERATIVE'),
        (N'MAS0173', N'MADHURI ASHISH SAWANT', 9, 5, N'MANAGER AT BRANCH', 1, N'OPERATIVE'),
        (N'MBG0230', N'MAMATA BASANT GOUR', 1, 3, N'OFFICER AT BRANCH', 1, N'OPERATIVE'),
        (N'MDL0166', N'MEGHA DEEPAK LOTLIKAR', 1, 3, N'OFFICER AT BRANCH', 1, N'OPERATIVE'),
        (N'MET0326', N'MALINI EKNATH TANDEL', 4, 2, N'SENIOR CLERK AT   BRANCH', 1, N'OPERATIVE'),
        (N'MGS0222', N'MANISH GIRIDHAR   SALUNKE', 99, 42, N'SR. CLERK AT CPS', 1, N'OPERATIVE'),
        (N'MLB0188', N'MAHESH LILADHAR   BHAYADE', 8, 3, N'OFFICER AT BRANCH', 1, N'OPERATIVE'),
        (N'MMD0209', N'MANASI MILIND DESAI', 5, 3, N'OFFICER AT BRANCH', 1, N'OPERATIVE'),
        (N'MMR0140', N'MANGESH MAHADEV RASAL', 4, 3, N'OFFICER AT BRANCH', 1, N'OPERATIVE'),
        (N'MRS0253', N'MENKA RAMESHWAR   SONAWANE', 2, 2, N'SENIOR CLERK AT   BRANCH', 1, N'OPERATIVE'),
        (N'MSP0276', N'MAITHILY SUMIT PATKAR', 99, 24, N'ASST. MANAGER AT HEAD   OFFICE', 1, N'OPERATIVE'),
        (N'MSS0258', N'MAHESH SONU SHINDA', 1, 2, N'SENIOR CLERK AT   BRANCH', 1, N'OPERATIVE'),
        (N'NAS0095', N'NANDA ANIL SALVE', 10, 5, N'MANAGER AT BRANCH', 1, N'OPERATIVE'),
        (N'NAW0128', N'NITIN ASHOK   WAINGANKAR', 6, 3, N'OFFICER AT BRANCH', 1, N'OPERATIVE'),
        (N'NEFT', N'USER FOR NEFT', 99, 90, N'E.D.P. STAFF', 1, N'OPERATIVE'),
        (N'NJT0224', N'NISHANT JAYPRAKASH   TALEKAR', 99, 25, N'MANAGER AT HEAD   OFFICE', 1, N'OPERATIVE'),
        (N'NKG0248', N'NEHA MAYUR CHATI', 11, 3, N'OFFICER AT BRANCH', 1, N'OPERATIVE'),
        (N'NLP0197', N'NARAYAN LAXMAN PARAB', 99, 23, N'HO OFFICER', 1, N'OPERATIVE'),
        (N'NSA0291', N'NISHA SACHIN ASWEKAR', 99, 21, N'CLERK AT HEAD OFFICE', 1, N'OPERATIVE'),
        (N'NSK0250', N'NILESH SHIVAJI KUDALE', 3, 1, N'CLERK AT BRANCH', 1, N'OPERATIVE'),
        (N'NVA0316', N'NEELYA VILAS   AGNIHOTRI', 12, 2, N'SENIOR CLERK AT   BRANCH', 1, N'OPERATIVE'),
        (N'OAP0298', N'ONKAR ARUN PATWARDHAN', 8, 3, N'OFFICER AT BRANCH', 1, N'OPERATIVE'),
        (N'OSS5400', N'OMKAR SANJAY SAWANT', 2, 1, N'CLERK AT BRANCH', 1, N'OPERATIVE'),
        (N'PBS0323', N'PRIYANKA BHIVAJI   SHINDE', 6, 3, N'OFFICER AT BRANCH', 1, N'OPERATIVE'),
        (N'PDJ0329', N'PRATIK DILIP JADHAV', 99, 90, N'E.D.P. STAFF', 1, N'OPERATIVE'),
        (N'PLR0229', N'PRATIKSHA LALIT RAUT', 2, 3, N'OFFICER AT BRANCH', 1, N'OPERATIVE'),
        (N'PMS0243', N'POOJA DHAWAL SHAH', 1, 2, N'SENIOR CLERK AT   BRANCH', 1, N'OPERATIVE'),
        (N'PNG5392', N'PRATHAMESH NANDAKUMAR   GOWARI', 12, 1, N'CLERK AT BRANCH', 1, N'OPERATIVE'),
        (N'PPK0067', N'PRASHANT PRABHAKAR   KUDTALKAR', 12, 5, N'MANAGER AT BRANCH', 1, N'OPERATIVE'),
        (N'PPK0089', N'POOJA PRASHANT   KUDTALKAR', 2, 5, N'MANAGER AT BRANCH', 1, N'OPERATIVE'),
        (N'PRD0110', N'PIYUSHKANT RAMAKANT   DUBEY', 99, 43, N'Officer CPS', 1, N'OPERATIVE'),
        (N'PRD0325', N'PARAG RAMESHCHANDRA   DEVLEKAR', 13, 3, N'OFFICER AT BRANCH', 1, N'OPERATIVE'),
        (N'PRV0331', N'PRASAD RAJAN   VEDPATHAK', 10, 2, N'SENIOR CLERK AT   BRANCH', 1, N'OPERATIVE'),
        (N'PSJ0295', N'PRATIK SUDHAKAR JOSHI', 5, 2, N'SENIOR CLERK AT   BRANCH', 1, N'OPERATIVE'),
        (N'PST0272', N'PRASHANTKUMAR SOMNATH   TRIPATHI', 99, 90, N'E.D.P. STAFF', 1, N'OPERATIVE'),
        (N'PTP0103', N'PRAMOD TUKARAM PAWAR', 7, 3, N'OFFICER AT BRANCH', 1, N'OPERATIVE'),
        (N'RBS0278', N'RUPESH BHAGWAN SHINDE', 2, 1, N'CLERK AT BRANCH', 1, N'OPERATIVE'),
        (N'RDA0155', N'RAJESH DAULAT AMBOKAR', 99, 24, N'ASST. MANAGER AT HEAD   OFFICE', 1, N'OPERATIVE'),
        (N'RDK0187', N'RAJESH DUDHAJI KAMBLE', 99, 23, N'HO OFFICER', 1, N'OPERATIVE'),
        (N'RGP0201', N'RAJASHRI KUNAL DATE', 10, 3, N'OFFICER AT BRANCH', 1, N'OPERATIVE'),
        (N'RGT0263', N'RAVISH GANESH   TRIPATHI', 13, 2, N'SENIOR CLERK AT   BRANCH', 1, N'OPERATIVE'),
        (N'RGW0324', N'RAHUL GYANOBA   WAGHMARE', 2, 2, N'SENIOR CLERK AT   BRANCH', 1, N'OPERATIVE'),
        (N'RJM0018', N'RAJESH JANAKRAJ MEHRA', 99, 25, N'MANAGER AT HEAD   OFFICE', 1, N'OPERATIVE'),
        (N'RPK0357', N'ROSHAN PADMAKAR   KULEKAR', 99, 45, N'MANAGER AT CPS', 1, N'OPERATIVE'),
        (N'RRK0152', N'RUTA RAJENDRA   KARLEKAR', 4, 3, N'OFFICER AT BRANCH', 1, N'OPERATIVE'),
        (N'RRS0150', N'RAJIVKUMAR RAVINDRA   SHRIVASTAV', 4, 4, N'ASST. MANAGER AT   BRANCH', 1, N'OPERATIVE'),
        (N'RSS0260', N'RAKESH SAKHARAM   SHELAR', 99, 1, N'CLERK AT BRANCH', 1, N'OPERATIVE'),
        (N'RYM0094', N'RAJEEV YASHWANT   MAYEKAR', 99, 45, N'MANAGER AT CPS', 1, N'OPERATIVE'),
        (N'SAD0076', N'SHEETAL AMRITLAL   DAMANIA', 11, 5, N'MANAGER AT BRANCH', 1, N'OPERATIVE'),
        (N'SAD0293', N'SUPRIYA A. DUDWADKAR', 3, 3, N'OFFICER AT BRANCH', 1, N'OPERATIVE'),
        (N'SAJ0119', N'SHILPA AVKASH JADHAV', 99, 24, N'ASST. MANAGER AT HEAD   OFFICE', 1, N'OPERATIVE'),
        (N'SBG0320', N'SAMEER BARKU GOVIND', 99, 2, N'SENIOR CLERK AT   BRANCH', 1, N'OPERATIVE'),
        (N'SBT0181', N'SONAL BHUSHAN THAKUR', 99, 43, N'Officer CPS', 1, N'OPERATIVE'),
        (N'SBY0336', N'SUNILKUMAR BABURAM   YADAV', 7, 2, N'SENIOR CLERK AT   BRANCH', 1, N'OPERATIVE'),
        (N'SCM0178', N'SANJAY CHINTU MOULE', 1, 2, N'SENIOR CLERK AT   BRANCH', 1, N'OPERATIVE'),
        (N'SDK0311', N'SANKALP DATTATRAY   KADAM', 3, 2, N'SENIOR CLERK AT   BRANCH', 1, N'OPERATIVE'),
        (N'SGB0080', N'SAVITA GUNESH BARVE', 1, 5, N'MANAGER AT BRANCH', 1, N'OPERATIVE'),
        (N'SHY0193', N'SHRADHANJALI   HARISHANKAR YADAV', 2, 3, N'OFFICER AT BRANCH', 1, N'OPERATIVE'),
        (N'SKA0153', N'SUNIL KISAN AVHAD', 99, 24, N'ASST. MANAGER AT HEAD   OFFICE', 1, N'OPERATIVE'),
        (N'SKM0069', N'SHUBHANGI KEDAR   MURKAR', 99, 25, N'MANAGER AT HEAD   OFFICE', 1, N'OPERATIVE'),
        (N'SKM0182', N'SANDEEP KISAN MORGHA', 13, 3, N'OFFICER AT BRANCH', 1, N'OPERATIVE'),
        (N'SKN0125', N'SWATI KEDAR NAIK', 99, 43, N'Officer CPS', 1, N'OPERATIVE'),
        (N'SMR5395', N'STUTEE MARUTI RANE', 10, 1, N'CLERK AT BRANCH', 1, N'OPERATIVE'),
        (N'SMS0362', N'SIDDHESH MADHAV   SAMANT', 99, 23, N'HO OFFICER', 1, N'OPERATIVE'),
        (N'SMV0290', N'SNEHAL MUKUND VAIDYA', 8, 2, N'SENIOR CLERK AT   BRANCH', 1, N'OPERATIVE'),
        (N'SNS0305', N'SWAPNIL NANDKUMAR   SAWANT', 1, 2, N'SENIOR CLERK AT   BRANCH', 1, N'OPERATIVE'),
        (N'SNT0242', N'SHRADDHA NARESH   THAKUR', 4, 3, N'OFFICER AT BRANCH', 1, N'OPERATIVE'),
        (N'SPP0332', N'SANDIP PRABHAKAR   PATIL', 99, 23, N'HO OFFICER', 1, N'OPERATIVE'),
        (N'SRA0147', N'SUNIL RAMCHANDRA   ANKAM', 3, 4, N'ASST. MANAGER AT   BRANCH', 1, N'OPERATIVE'),
        (N'SRS0254', N'SACHIN RAJU SALVI', 99, 41, N'CLERK AT CPS', 1, N'OPERATIVE'),
        (N'SRY0130', N'SUNIL RAMBIHARI YADAV', 12, 3, N'OFFICER AT BRANCH', 1, N'OPERATIVE'),
        (N'SSA0327', N'SHREYA SURENDRA AYARE', 1, 2, N'SENIOR CLERK AT   BRANCH', 1, N'OPERATIVE'),
        (N'SSB0177', N'SANJAY SAMBHAJI   BAVISKAR', 7, 3, N'OFFICER AT BRANCH', 1, N'OPERATIVE'),
        (N'SSD0129', N'SHARAD SHANTARAM   DHADVE', 99, 43, N'Officer CPS', 1, N'OPERATIVE'),
        (N'SSG0318', N'SHAILENDRA SITARAM   GIRKAR', 9, 2, N'SENIOR CLERK AT   BRANCH', 1, N'OPERATIVE'),
        (N'SSK0116', N'SHYAM SUDHAKAR KHAIRE', 6, 5, N'MANAGER AT BRANCH', 1, N'OPERATIVE'),
        (N'SSN0189', N'SMITA SANDEEP NEHETE', 99, 23, N'HO OFFICER', 1, N'OPERATIVE'),
        (N'SSN0279', N'SMITA SHANTARAM NAIK', 7, 2, N'SENIOR CLERK AT   BRANCH', 1, N'OPERATIVE'),
        (N'SSP0216', N'SACHIN SAJJAN PAWAR', 9, 2, N'SENIOR CLERK AT   BRANCH', 1, N'OPERATIVE'),
        (N'SSR0238', N'SUPRIYA SAHADEV RANE', 9, 3, N'OFFICER AT BRANCH', 1, N'OPERATIVE'),
        (N'STD0297', N'SANDEEP TUKARAM   DIVEKAR', 11, 2, N'SENIOR CLERK AT   BRANCH', 1, N'OPERATIVE'),
        (N'SVP0247', N'SWAPNIL VIJAY PATIL', 99, 23, N'HO OFFICER', 1, N'OPERATIVE'),
        (N'TNT0261', N'TANVI NILESH THAKUR', 1, 3, N'OFFICER AT BRANCH', 1, N'OPERATIVE'),
        (N'TSK0328', N'TANVI SANDESH KHAIRE', 99, 41, N'CLERK AT CPS', 1, N'OPERATIVE'),
        (N'UBP0210', N'URMILA BHARATBHUSHAN   PARAB', 4, 2, N'SENIOR CLERK AT   BRANCH', 1, N'OPERATIVE'),
        (N'UDY0168', N'USHA DANBAHADUR YADAV', 2, 3, N'OFFICER AT BRANCH', 1, N'OPERATIVE'),
        (N'UMM0164', N'UJJWALA MAHENDRA   MAHADIK', 99, 24, N'ASST. MANAGER AT HEAD   OFFICE', 1, N'OPERATIVE'),
        (N'VAA0088', N'VAISHALI ASHUTOSH   AMDEKAR', 11, 3, N'OFFICER AT BRANCH', 1, N'OPERATIVE'),
        (N'VBD0105', N'VINAYAK BABAJI DESAI', 9, 2, N'SENIOR CLERK AT   BRANCH', 1, N'OPERATIVE'),
        (N'VBK0113', N'VILAS BALKRISHNA   KASLE', 6, 3, N'OFFICER AT BRANCH', 1, N'OPERATIVE'),
        (N'VBT0330', N'VANDANA BHOLAPRASAD   TIWARI', 5, 3, N'OFFICER AT BRANCH', 1, N'OPERATIVE'),
        (N'VGS0123', N'VIMAL GUNVANT SONI', 99, 23, N'HO OFFICER', 1, N'OPERATIVE'),
        (N'VMD0322', N'VINOD MOHAN DHAGE', 10, 3, N'OFFICER AT BRANCH', 1, N'OPERATIVE'),
        (N'VPM0142', N'VITTHAL PRABHAKAR   MANE', 13, 4, N'ASST. MANAGER AT   BRANCH', 1, N'OPERATIVE'),
        (N'VRR0344', N'VANDANA RAMCHANDRA   RAORANE', 5, 2, N'SENIOR CLERK AT   BRANCH', 1, N'OPERATIVE'),
        (N'VSJ0100', N'VIJAY SAKHARAM JADHAV', 99, 41, N'CLERK AT CPS', 1, N'OPERATIVE'),
        (N'VSM0118', N'VISHWAS SHRIDHAR MANE', 2, 4, N'ASST. MANAGER AT   BRANCH', 1, N'OPERATIVE'),
        (N'VVP0245', N'VAISHNAVI VAIBHAV   PATIL', 99, 23, N'HO OFFICER', 1, N'OPERATIVE'),
        (N'WEB', N'USER FOR SMS BANKING', 99, 90, N'E.D.P. STAFF', 1, N'OPERATIVE'),
        (N'EMP0001', N'YOGESH NATHURAM   SHINDE', 5, 2, N'SENIOR CLERK AT   BRANCH', 1, N'OPERATIVE')
 ) AS V(UsrCode1, UsrName, UsrBrCode, GrpCd, CodeDesc, Status, StatusDesc)
WHERE NOT EXISTS
(
    SELECT 1 FROM dbo.UserMaster U
    WHERE U.UsrCode1=V.UsrCode1 AND U.UsrBrCode=V.UsrBrCode
);
GO



/* Add missing branch codes from the user master. */
INSERT INTO dbo.BranchMaster (BrCode)
SELECT DISTINCT U.UsrBrCode
FROM dbo.UserMaster U
WHERE NOT EXISTS
(
    SELECT 1 FROM dbo.BranchMaster B WHERE B.BrCode=U.UsrBrCode
);
GO

IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name=N'FK_UserMaster_BranchMaster')
BEGIN
    ALTER TABLE dbo.UserMaster WITH CHECK
    ADD CONSTRAINT FK_UserMaster_BranchMaster
        FOREIGN KEY (UsrBrCode) REFERENCES dbo.BranchMaster(BrCode);
END;
GO

/* Link existing branch columns to BranchMaster.
   BranchMaster is populated from existing records before these FKs are created. */
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name=N'FK_BalanceFetchingData_BranchMaster')
BEGIN
    ALTER TABLE dbo.BalanceFetchingData WITH CHECK
    ADD CONSTRAINT FK_BalanceFetchingData_BranchMaster
        FOREIGN KEY (BrCode) REFERENCES dbo.BranchMaster(BrCode);
END;
GO

IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name=N'FK_SecurityMaster_BranchMaster')
BEGIN
    ALTER TABLE dbo.SecurityMaster WITH CHECK
    ADD CONSTRAINT FK_SecurityMaster_BranchMaster
        FOREIGN KEY (BrCode) REFERENCES dbo.BranchMaster(BrCode);
END;
GO

/* PROCEDURE: RECALCULATE SHARE AMOUNT */
IF OBJECT_ID(N'dbo.usp_RecalcShareAmt', N'P') IS NULL
BEGIN
    EXEC(N'CREATE PROCEDURE dbo.usp_RecalcShareAmt AS BEGIN SET NOCOUNT ON; END');
END;
GO

ALTER PROCEDURE dbo.usp_RecalcShareAmt
AS
BEGIN
    SET NOCOUNT ON;

    UPDATE S
    SET ShareAmt=CAST(S.ShareUnit*M.SharMktVal AS DECIMAL(19,4))
    FROM dbo.SecurityMaster S
    CROSS APPLY
    (
        SELECT TOP (1) V.SharMktVal
        FROM dbo.ShareMarketValue V
        WHERE V.SrNo=S.SrNo
          AND V.ShareCo=S.ShareCo
          AND V.ShareUnit=S.ShareUnit
          AND V.Effdate<=GETDATE()
        ORDER BY V.Effdate DESC
    ) M;
END;
GO

/* TRIGGER 1: recalculate ShareAmt after SecurityMaster insert/update */
IF OBJECT_ID(N'dbo.trg_SecurityMaster_CalculateShareAmt', N'TR') IS NULL
BEGIN
    EXEC(N'CREATE TRIGGER dbo.trg_SecurityMaster_CalculateShareAmt
    ON dbo.SecurityMaster AFTER INSERT, UPDATE AS BEGIN SET NOCOUNT ON; END');
END;
GO

ALTER TRIGGER dbo.trg_SecurityMaster_CalculateShareAmt
ON dbo.SecurityMaster
AFTER INSERT, UPDATE
AS
BEGIN
    SET NOCOUNT ON;

    IF TRIGGER_NESTLEVEL() > 1 RETURN;

    UPDATE S
    SET ShareAmt=CAST(S.ShareUnit*M.SharMktVal AS DECIMAL(19,4))
    FROM dbo.SecurityMaster S
    INNER JOIN inserted I
        ON I.BrCode=S.BrCode
       AND I.AcNo=S.AcNo
       AND I.Sancdt=S.Sancdt
       AND I.SrNo=S.SrNo
       AND I.ShareCo=S.ShareCo
       AND I.ShareUnit=S.ShareUnit
    CROSS APPLY
    (
        SELECT TOP (1) V.SharMktVal
        FROM dbo.ShareMarketValue V
        WHERE V.SrNo=S.SrNo
          AND V.ShareCo=S.ShareCo
          AND V.ShareUnit=S.ShareUnit
          AND V.Effdate<=GETDATE()
        ORDER BY V.Effdate DESC
    ) M;
END;
GO

/* TRIGGER 2: refresh ShareAmt after market-value insert/update/delete */
IF OBJECT_ID(N'dbo.trg_ShareMarketValue_RefreshSecurity', N'TR') IS NULL
BEGIN
    EXEC(N'CREATE TRIGGER dbo.trg_ShareMarketValue_RefreshSecurity
    ON dbo.ShareMarketValue AFTER INSERT, UPDATE, DELETE AS BEGIN SET NOCOUNT ON; END');
END;
GO

ALTER TRIGGER dbo.trg_ShareMarketValue_RefreshSecurity
ON dbo.ShareMarketValue
AFTER INSERT, UPDATE, DELETE
AS
BEGIN
    SET NOCOUNT ON;

    ;WITH A AS
    (
        SELECT SrNo, ShareCo, ShareUnit FROM inserted
        UNION
        SELECT SrNo, ShareCo, ShareUnit FROM deleted
    )
    UPDATE S
    SET ShareAmt=CAST(S.ShareUnit*M.SharMktVal AS DECIMAL(19,4))
    FROM dbo.SecurityMaster S
    INNER JOIN A
        ON A.SrNo=S.SrNo
       AND A.ShareCo=S.ShareCo
       AND A.ShareUnit=S.ShareUnit
    CROSS APPLY
    (
        SELECT TOP (1) V.SharMktVal
        FROM dbo.ShareMarketValue V
        WHERE V.SrNo=S.SrNo
          AND V.ShareCo=S.ShareCo
          AND V.ShareUnit=S.ShareUnit
          AND V.Effdate<=GETDATE()
        ORDER BY V.Effdate DESC
    ) M;
END;
GO

/* FINAL VERIFICATION */
SELECT TABLE_NAME
FROM INFORMATION_SCHEMA.TABLES
WHERE TABLE_SCHEMA='dbo' AND TABLE_TYPE='BASE TABLE'
ORDER BY TABLE_NAME;
GO

SELECT COLUMN_NAME, DATA_TYPE, CHARACTER_MAXIMUM_LENGTH, IS_NULLABLE
FROM INFORMATION_SCHEMA.COLUMNS
WHERE TABLE_SCHEMA='dbo' AND TABLE_NAME='SecurityMaster'
ORDER BY ORDINAL_POSITION;
GO

SELECT COUNT(*) AS UserMasterRows FROM dbo.UserMaster;
SELECT COUNT(*) AS ShareCompanyRows FROM dbo.ShareCompany;
SELECT BrCode FROM dbo.BranchMaster ORDER BY BrCode;
GO

SELECT name, type_desc
FROM sys.objects
WHERE name IN
(
    'usp_RecalcShareAmt',
    'trg_SecurityMaster_CalculateShareAmt',
    'trg_ShareMarketValue_RefreshSecurity'
)
ORDER BY name;
GO





SELECT name AS TableName FROM sys.tables ORDER BY name;



USE LoanShareDB;
GO

SELECT * FROM dbo.BalanceFetchingData;

SELECT * FROM dbo.SecurityMaster;

SELECT * FROM dbo.ShareMarketValue;

Select * FROM dbo.ShareCompany

Select * FROM dbo.BranchMaster

Select * FROM dbo.UserMaster