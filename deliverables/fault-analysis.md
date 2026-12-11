# Fault Analysis: Silent Loss in Ingest Pipeline

## Fault Description

**Silent Loss Due to Retry Exhaustion**

The ingest Lambda uses exponential backoff with bounded retries (MAX_RETRIES=2) for DynamoDB PutItem operations. When the service experiences high load or DynamoDB throttling, retries can exhaust without any alert or recovery mechanism. This leads to log events being silently dropped without any notification or persistence.

**Impact**:
- Incidents may be missed entirely, breaking the debugging workflow
- No visibility into data loss for operational monitoring
- Difficult to recover lost events after the fact

**Latency Impact**: 
- Each retry adds latency (25ms base, 50ms, 100ms = 175ms worst case)
- If all retries exhaust, the request fails but still returns 200 OK to CloudWatch (silent loss)
- No direct latency increase from the failure itself, but missed incidents require longer diagnosis windows

## Fix 1: DynamoDB Streams + Dead Letter Queue

### AWS Console Configuration
1. **DynamoDB Table → Triggers → Add Trigger**
   - Select: `ouija-incidents` table
   - Trigger type: DynamoDB Stream
   - Stream view type: NEW_AND_OLD_IMAGES
   - Lambda function: `ouija-ingest-fn` (create a new DLQ handler function)
   - Batch size: 1 (process each failed item individually)
   - Starting position: LATEST
   - Enable trigger

2. **Create Dead Letter Queue**
   - SQS Console → Create queue
   - Queue name: `ouija-ingest-dlq`
   - Standard queue (no need for FIFO)
   - Set retention: 14 days
   - Set delay: 0 seconds
   - Set visibility timeout: 300 seconds (5 minutes)

3. **Configure Retry Policy**
   - Create a new Lambda function: `ouija-ingest-dlq-handler`
   - Configure DLQ on main function:
     - Destination: `ouija-ingest-dlq`
     - On failure: Send to DLQ
   - Configure DLQ handler to:
     - Read failed events from DLQ
     - Log the failure with full context
     - Implement manual retry with extended backoff
     - Send alerts via SNS if retry fails again

### Cost Analysis
- **DynamoDB Stream**: No additional cost for the stream itself
- **SQS Standard Queue**: ~$0.40/month for 1M requests (well within $5/day cap)
- **Lambda invocations**: Free tier covers 1M requests/month
- **Estimated monthly cost**: ~$0.40

### System Changes
- Failed DynamoDB writes now go to DLQ instead of being silently dropped
- Additional Lambda function needed for DLQ processing
- Explicit error handling and alerting on failure
- Events can be replayed from DLQ if needed

### Verification
1. Trigger a failure by throttling DynamoDB (use AWS CLI to set ProvisionedThroughput to 1 WCU)
2. Send test events that will fail
3. Check SQS queue for messages in DLQ
4. Verify DLQ handler processes messages and logs them
5. Confirm alerts are sent via SNS

---

## Fix 2: CloudWatch Alarms for Ingest Failures

### AWS Console Configuration
1. **CloudWatch Console → Alarms → Create Alarm**
   - Metric: `ouija-ingest-fn` → `Errors` (Lambda metrics)
   - Statistic: Sum
   - Period: 60 seconds (1 minute)
   - Condition: Threshold type = Static
   - Threshold = 0 (alarm if any errors occur)
   - Evaluation period: 1/1

2. **Add Alarm Action → Notification**
   - Create new topic: `ouija-ingest-alerts`
   - Add email subscription for operational team
   - Confirm subscription via email

3. **Create Additional Metric Filter**
   - CloudWatch Logs → Log groups → `/aws/lambda/ouija-ingest-fn`
   - Filter pattern: `[msg="ERROR", ...]` or `[msg="*Retry exhausted*"]`
   - Metric name: `IngestFailures`
   - Metric value: 1
   - Create alarm on this metric for detailed tracking

4. **Enhanced Monitoring**
   - Enable Detailed Monitoring for Lambda function
   - Add custom metric for `RetryExhaustionCount`
   - Create dashboard widget to visualize failure rate

### Cost Analysis
- **CloudWatch Alarms**: $0.50/month per alarm (first 100 alarms free)
- **SNS Notifications**: Free for first 100 notifications/month
- **CloudWatch Logs**: Already included in Lambda costs
- **Estimated monthly cost**: ~$0.50

### System Changes
- Immediate alerting on any ingest failures
- No automatic recovery, but operational visibility
- Enables rapid manual intervention
- Can be combined with Lambda Destinations for async handling

### Verification
1. Force a failure by introducing an error in the handler code
2. Send test events that trigger the error
3. Verify CloudWatch alarm triggers
4. Confirm email notification is received
5. Check CloudWatch Logs for error details

---

## Comparative Analysis

| Aspect | Fix 1: DLQ | Fix 2: CloudWatch Alarms |
|--------|-----------|--------------------------|
| **Automatic Recovery** | Yes (retry from DLQ) | No (manual only) |
| **Data Loss Prevention** | Complete (events persisted) | Partial (alert only) |
| **Implementation Complexity** | Medium (2 functions + SQS) | Low (config only) |
| **Cost** | $0.40/month | $0.50/month |
| **Operational Overhead** | Low (automated) | High (manual response) |
| **Replay Capability** | Yes (from DLQ) | No |
| **Best For** | Production reliability | Quick visibility improvement |

## Recommendation

**Use Fix 1 (DLQ) for production** because:
- Silent loss cannot be fixed with alerts alone
- DLQ provides durability guarantees
- Lower cost than Fix 2 when considering operational time
- Enables automated recovery workflows

**Use Fix 2 as interim solution** if:
- Quick visibility improvement is needed
- Resources for DLQ implementation are limited
- Manual response SLA is acceptable

## Implementation Order

1. **Immediate**: Deploy Fix 2 (CloudWatch Alarms) for visibility
2. **Short-term**: Test Fix 1 (DLQ) in staging environment
3. **Production**: Deploy Fix 1, decommission Fix 2 alarms