# Log Ingest: Tasks
- [x] 1. Scaffold `services/ingest` (TS, Vitest, fast-check)
- [x] 2. Implement `parseLine` + unit tests + PBT (never throws, length cap)
- [x] 3. Implement `groupEvents` + tests (window grouping, 50-event cap)
- [x] 4. Implement `decode` for CloudWatch payloads + tests
- [x] 5. Implement handler + DynamoDB write (mock client in tests)
- [x] 6. CDK: table, GSI, ingest Lambda, subscription filter, grants
- [ ] 7. Victim service that emits JSON error logs on demand
- [ ] 8. End-to-end check: trigger error -> incident row appears
