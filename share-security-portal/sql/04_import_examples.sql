USE LoanShareDB;
GO
/* A) CSV file (SQL 2017+). Path is on the SQL SERVER machine; its service account needs read access.
      FIRE_TRIGGERS is required, otherwise ShareAmt is not calculated. Fails on duplicate keys -> see staging pattern (D). */
BULK INSERT dbo.BalanceFetchingData FROM 'C:\import\balances.csv'
WITH (FORMAT='CSV', FIRSTROW=2, FIELDTERMINATOR=',', ROWTERMINATOR='0x0a', FIRE_TRIGGERS);

/* B) Excel file (needs the free "Microsoft ACE OLEDB" provider + Ad Hoc Distributed Queries enabled) */
INSERT dbo.ShareMarketValue (SrNo,ShareCo,ShareUnit,Effdate,SharMktVal)
SELECT SrNo,ShareCo,ShareUnit,Effdate,SharMktVal
FROM OPENROWSET('Microsoft.ACE.OLEDB.12.0','Excel 12.0;Database=C:\import\mv.xlsx;HDR=YES','SELECT * FROM [Sheet1$]');

/* C) Another SQL Server database: same server = 3-part name; different server = linked server */
INSERT dbo.SecurityMaster (BrCode,AcNo,Sancdt,SancAmt,SrNo,ShareCo,ShareUnit,ShareAmt)
SELECT BrCode,AcNo,Sancdt,SancAmt,SrNo,ShareCo,ShareUnit,ShareAmt FROM OtherDb.dbo.SomeTable;
-- different server: FROM [LINKEDSRV].OtherDb.dbo.SomeTable

/* D) Safest pattern: load into a staging table, then MERGE (insert new, update existing, no duplicate-key failures) */
SELECT TOP 0 * INTO #stg FROM dbo.BalanceFetchingData;
-- ...load #stg using A, B, C or the Import Wizard...
MERGE dbo.BalanceFetchingData t USING #stg s ON t.BrCode=s.BrCode AND t.AcNo=s.AcNo AND t.BalDate=s.BalDate
WHEN MATCHED THEN UPDATE SET BalOs=s.BalOs
WHEN NOT MATCHED THEN INSERT (BrCode,AcNo,BalDate,BalOs) VALUES (s.BrCode,s.AcNo,s.BalDate,s.BalOs);

/* E) After any bulk load that skipped triggers (Import Wizard, bcp), or daily via SQL Server Agent
      (picks up market values whose Effdate has arrived): */
EXEC dbo.usp_RecalcShareAmt;
