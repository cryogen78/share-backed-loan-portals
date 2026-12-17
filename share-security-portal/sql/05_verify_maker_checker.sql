USE LoanShareDB;
GO
-- Read-only preflight checks. Run against the actual database used by the portal.
SELECT TABLE_SCHEMA, TABLE_NAME, COLUMN_NAME, DATA_TYPE
FROM INFORMATION_SCHEMA.COLUMNS
WHERE TABLE_SCHEMA='dbo'
  AND ((TABLE_NAME='UserMaster' AND COLUMN_NAME IN ('UsrCode1','UsrBrCode','GrpCd','CodeDesc','Status'))
    OR (TABLE_NAME='SecurityMaster' AND COLUMN_NAME IN ('MakerName','MakerDate','CheckerName','CheckerDate','Status','ModifiedBy','ModifiedDate')))
ORDER BY TABLE_NAME, ORDINAL_POSITION;
GO
SELECT GrpCd, CodeDesc, COUNT(*) AS UserCount
FROM dbo.UserMaster
GROUP BY GrpCd, CodeDesc
ORDER BY GrpCd, CodeDesc;
GO
SELECT Status, COUNT(*) AS RecordCount
FROM dbo.SecurityMaster
GROUP BY Status
ORDER BY Status;
GO
