#!/usr/bin/env python3
"""Replay original CloudWatch Logs subscription events retained in the Candidate A SQS DLQ.

The guide's Appendix D specifies this behaviour but did not provide source code. This
implementation processes one queue message at a time, synchronously invokes the ingest
Lambda with the original event wrapper, and deletes a message only after a successful
function response. It intentionally invokes the first successful message twice by default
to challenge the handler's idempotency protection.

Required:
  QUEUE_URL environment variable or --queue-url
  RUN_ID environment variable or --run-id (used to validate the DLQ payload)

Optional:
  AWS_REGION / --region       Verified deployment Region
  FUNCTION_NAME / --function-name (default: ouija-ingest-fn)
  --skip-duplicate-test       Do not intentionally invoke the first message twice
  --max-messages N            Stop after N successfully processed SQS messages

Run only after DynamoDB access is restored and the Lambda asynchronous retry cycle has ended.
"""

from __future__ import annotations

import argparse
import base64
import gzip
import json
import os
import sys
from typing import Any

import boto3
from botocore.exceptions import BotoCoreError, ClientError


def decode_and_validate_dlq_body(body: str, run_id: str) -> int:
    """Return number of matching events; raise when body is not the expected run payload."""
    try:
        event = json.loads(body)
        encoded = event["awslogs"]["data"]
        compressed = base64.b64decode(encoded, validate=True)
        payload = json.loads(gzip.decompress(compressed).decode("utf-8"))
    except (json.JSONDecodeError, KeyError, TypeError, ValueError, OSError) as exc:
        raise ValueError(
            "SQS body is not a valid original CloudWatch Logs subscription event "
            "(awslogs.data base64/gzip envelope). The message has been left in the queue."
        ) from exc

    log_events = payload.get("logEvents")
    if not isinstance(log_events, list) or not log_events:
        raise ValueError("DLQ payload contains no logEvents. Message left in the queue.")

    matching = 0
    for item in log_events:
        try:
            app_record = json.loads(item["message"])
        except (KeyError, TypeError, json.JSONDecodeError):
            continue
        correlation_id = app_record.get("correlationId")
        if isinstance(correlation_id, str) and correlation_id.startswith(run_id):
            matching += 1

    if matching == 0:
        raise ValueError(
            f"DLQ payload contains no correlationId beginning with RUN_ID={run_id!r}. "
            "Message left in the queue; check the queue and run label."
        )
    return matching


def invoke_original_event(lam: Any, function_name: str, body: str, label: str) -> None:
    response = lam.invoke(
        FunctionName=function_name,
        InvocationType="RequestResponse",
        Payload=body.encode("utf-8"),
    )
    payload_stream = response.get("Payload")
    payload_text = payload_stream.read().decode("utf-8", errors="replace") if payload_stream else ""
    if response.get("FunctionError"):
        raise RuntimeError(
            f"Lambda reported FunctionError during {label}. The SQS message will not be deleted. "
            f"FunctionError={response.get('FunctionError')}; payload={payload_text[:4000]}"
        )
    if response.get("StatusCode", 0) != 200:
        raise RuntimeError(
            f"Unexpected Lambda Invoke StatusCode={response.get('StatusCode')} during {label}. "
            "The SQS message will not be deleted."
        )
    if payload_text:
        print(f"  Lambda {label} response: {payload_text[:1000]}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--queue-url", default=os.environ.get("QUEUE_URL"), help="SQS DLQ URL")
    parser.add_argument("--run-id", default=os.environ.get("RUN_ID"), help="Candidate A publisher run ID")
    parser.add_argument("--region", default=os.environ.get("AWS_REGION") or os.environ.get("AWS_DEFAULT_REGION"))
    parser.add_argument("--function-name", default=os.environ.get("FUNCTION_NAME", "ouija-ingest-fn"))
    parser.add_argument("--visibility-timeout", type=int, default=300)
    parser.add_argument("--max-messages", type=int, default=0, help="Optional successful-message limit; 0 means drain visible messages")
    parser.add_argument("--skip-duplicate-test", action="store_true", help="Skip the intentional second invocation of the first message")
    args = parser.parse_args()

    if not args.queue_url:
        parser.error("Set QUEUE_URL or supply --queue-url.")
    if not args.run_id:
        parser.error("Set RUN_ID or supply --run-id so queue messages can be checked against the intended test run.")
    if args.visibility_timeout < 1 or args.visibility_timeout > 43200:
        parser.error("--visibility-timeout must be between 1 and 43200 seconds.")
    if args.max_messages < 0:
        parser.error("--max-messages cannot be negative.")

    session = boto3.Session()
    region = args.region or session.region_name
    if not region:
        parser.error("No AWS Region found. Set AWS_REGION to the verified deployment Region.")

    sqs = boto3.client("sqs", region_name=region)
    lam = boto3.client("lambda", region_name=region)

    queue_attrs = sqs.get_queue_attributes(
        QueueUrl=args.queue_url,
        AttributeNames=["QueueArn", "VisibilityTimeout", "MessageRetentionPeriod", "ApproximateNumberOfMessages", "ApproximateNumberOfMessagesNotVisible"],
    ).get("Attributes", {})
    print("Task 0 Candidate A DLQ replay")
    print(f"Region: {region}")
    print(f"Queue ARN: {queue_attrs.get('QueueArn', 'not returned')}")
    print(f"Lambda function: {args.function_name}")
    print(f"Target run ID: {args.run_id}")
    print(f"Queue visible messages at start: {queue_attrs.get('ApproximateNumberOfMessages', 'unknown')}")
    print(f"Queue in-flight messages at start: {queue_attrs.get('ApproximateNumberOfMessagesNotVisible', 'unknown')}")
    print("Messages are processed sequentially and deleted only after Lambda success.")

    processed_messages = 0
    replayed_events = 0
    duplicate_challenge_done = False

    while args.max_messages == 0 or processed_messages < args.max_messages:
        result = sqs.receive_message(
            QueueUrl=args.queue_url,
            MaxNumberOfMessages=1,
            WaitTimeSeconds=10,
            VisibilityTimeout=args.visibility_timeout,
            AttributeNames=["ApproximateReceiveCount", "SentTimestamp"],
        )
        messages = result.get("Messages", [])
        if not messages:
            break

        message = messages[0]
        receipt_handle = message["ReceiptHandle"]
        body = message["Body"]
        try:
            event_count = decode_and_validate_dlq_body(body, args.run_id)
            receive_count = message.get("Attributes", {}).get("ApproximateReceiveCount", "unknown")
            message_id = message.get("MessageId", "unknown")
            print(f"Processing SQS message {message_id}; matching events={event_count}; receive count={receive_count}")

            invoke_original_event(lam, args.function_name, body, "replay")

            # Run exactly one intentional duplicate challenge before deleting its queue message.
            # If this invocation fails, the message remains in the DLQ for inspection/retry.
            if not args.skip_duplicate_test and not duplicate_challenge_done:
                invoke_original_event(lam, args.function_name, body, "duplicate-idempotency challenge")
                duplicate_challenge_done = True
                print("  Duplicate challenge submitted; verify reconciliation shows no duplicate event IDs.")

            sqs.delete_message(QueueUrl=args.queue_url, ReceiptHandle=receipt_handle)
            processed_messages += 1
            replayed_events += event_count
            print(f"Deleted message after successful replay. Messages processed: {processed_messages}; matching events submitted: {replayed_events}")

        except Exception:
            print(
                "Replay stopped. This message was not deleted; it will become visible again "
                "after the visibility timeout. Inspect the Lambda logs before retrying.",
                file=sys.stderr,
            )
            raise

    final_attrs = sqs.get_queue_attributes(
        QueueUrl=args.queue_url,
        AttributeNames=["ApproximateNumberOfMessages", "ApproximateNumberOfMessagesNotVisible"],
    ).get("Attributes", {})
    print("\nDLQ REPLAY PASS COMPLETE")
    print(f"Messages successfully processed: {processed_messages}")
    print(f"Matching source events submitted (not a persisted-event count): {replayed_events}")
    print(f"Visible messages remaining: {final_attrs.get('ApproximateNumberOfMessages', 'unknown')}")
    print(f"In-flight messages remaining: {final_attrs.get('ApproximateNumberOfMessagesNotVisible', 'unknown')}")
    if final_attrs.get("ApproximateNumberOfMessagesNotVisible", "0") not in ("0", "unknown"):
        print("WARNING: Some queue messages are still in flight. Check for another consumer or wait for visibility timeout.")
    print("Run reconcile_task0_run.py now. DynamoDB event-level reconciliation, not SQS deletion, proves recovery.")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (BotoCoreError, ClientError, ValueError, RuntimeError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        raise SystemExit(1)
