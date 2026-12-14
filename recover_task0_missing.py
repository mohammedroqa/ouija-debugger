#!/usr/bin/env python3
"""Recover only missing Candidate B events from their original CloudWatch Logs stream.

The script defaults to a dry run. Add --execute only after DynamoDB access has been
restored and the original ingest Lambda retry cycle has ended.

Required environment variables:
  RUN_ID      Exact Candidate B run ID printed by publish_task0_events.py
  LOG_STREAM  Exact Candidate B source log stream

Optional environment variables:
  AWS_REGION  Verified deployment Region (CloudShell Region is used if omitted)
  LOG_GROUP   Source log group (default: /aws/lambda/ouija-victim-fn)
  TABLE_NAME  DynamoDB table (default: ouija-incidents)
  FUNCTION_NAME (default: ouija-ingest-fn)
  RECOVERY_BATCH_SIZE (default: 200)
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


def positive_int(value: str) -> int:
    try:
        number = int(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError("must be an integer") from exc
    if number < 1:
        raise argparse.ArgumentTypeError("must be at least 1")
    return number


def read_source_events(logs: Any, log_group: str, log_stream: str, run_id: str) -> list[dict[str, Any]]:
    # Keep one source record per correlationId; the publisher is expected to make them unique.
    source_by_id: dict[str, dict[str, Any]] = {}
    paginator = logs.get_paginator("filter_log_events")
    for page in paginator.paginate(logGroupName=log_group, logStreamNames=[log_stream]):
        for record in page.get("events", []):
            try:
                app_event = json.loads(record["message"])
            except (KeyError, TypeError, json.JSONDecodeError):
                continue
            correlation_id = app_event.get("correlationId")
            if not isinstance(correlation_id, str) or not correlation_id.startswith(run_id):
                continue
            source_by_id.setdefault(correlation_id, {
                "id": record.get("eventId") or correlation_id,
                "timestamp": int(record.get("timestamp", app_event.get("timestamp"))),
                "message": record["message"],
                "correlationId": correlation_id,
                "service": app_event.get("service", "unknown"),
            })
    return list(source_by_id.values())


def read_persisted_ids(table: Any) -> set[str]:
    present_ids: set[str] = set()
    last_key = None
    while True:
        scan_args: dict[str, Any] = {
            "ProjectionExpression": "#events",
            "ExpressionAttributeNames": {"#events": "events"},
        }
        if last_key:
            scan_args["ExclusiveStartKey"] = last_key
        response = table.scan(**scan_args)
        for item in response.get("Items", []):
            for stored_event in item.get("events", []) or []:
                if isinstance(stored_event, dict):
                    correlation_id = stored_event.get("correlationId")
                    if isinstance(correlation_id, str):
                        present_ids.add(correlation_id)
        last_key = response.get("LastEvaluatedKey")
        if not last_key:
            break
    return present_ids


def build_lambda_subscription_event(
    records: list[dict[str, Any]], log_group: str, log_stream: str, account_id: str
) -> dict[str, Any]:
    cw_payload = {
        "messageType": "DATA_MESSAGE",
        "owner": account_id,
        "logGroup": log_group,
        "logStream": log_stream,
        "subscriptionFilters": ["Task0ManualRecovery"],
        "logEvents": [
            {"id": record["id"], "timestamp": record["timestamp"], "message": record["message"]}
            for record in records
        ],
    }
    compressed = gzip.compress(json.dumps(cw_payload, separators=(",", ":")).encode("utf-8"))
    return {"awslogs": {"data": base64.b64encode(compressed).decode("ascii")}}


def invoke_batch(lam: Any, function_name: str, event: dict[str, Any], batch_number: int) -> None:
    response = lam.invoke(
        FunctionName=function_name,
        InvocationType="RequestResponse",
        Payload=json.dumps(event).encode("utf-8"),
    )
    payload_stream = response.get("Payload")
    payload_text = payload_stream.read().decode("utf-8", errors="replace") if payload_stream else ""
    if response.get("FunctionError"):
        raise RuntimeError(
            f"Manual recovery failed for batch {batch_number}. FunctionError={response.get('FunctionError')}; "
            f"payload={payload_text[:4000]}"
        )
    if payload_text:
        print(f"Lambda response for batch {batch_number}: {payload_text[:1000]}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run-id", default=os.environ.get("RUN_ID"), help="Candidate B publisher run ID")
    parser.add_argument("--log-stream", default=os.environ.get("LOG_STREAM"), help="Candidate B source log stream")
    parser.add_argument("--region", default=os.environ.get("AWS_REGION") or os.environ.get("AWS_DEFAULT_REGION"))
    parser.add_argument("--log-group", default=os.environ.get("LOG_GROUP", "/aws/lambda/ouija-victim-fn"))
    parser.add_argument("--table", default=os.environ.get("TABLE_NAME", "ouija-incidents"))
    parser.add_argument("--function-name", default=os.environ.get("FUNCTION_NAME", "ouija-ingest-fn"))
    parser.add_argument("--batch-size", type=positive_int, default=positive_int(os.environ.get("RECOVERY_BATCH_SIZE", "200")))
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--execute", action="store_true", help="Actually invoke Lambda to recover missing events")
    mode.add_argument("--dry-run", action="store_true", help="List missing events only (default)")
    args = parser.parse_args()

    if not args.run_id or not args.log_stream:
        parser.error("Set RUN_ID and LOG_STREAM or supply --run-id and --log-stream.")

    session = boto3.Session()
    region = args.region or session.region_name
    if not region:
        parser.error("No AWS Region found. Set AWS_REGION to the verified deployment Region.")

    logs = boto3.client("logs", region_name=region)
    dynamodb = boto3.resource("dynamodb", region_name=region)
    lam = boto3.client("lambda", region_name=region)
    sts = boto3.client("sts", region_name=region)
    table = dynamodb.Table(args.table)

    source_records = read_source_events(logs, args.log_group, args.log_stream, args.run_id)
    if not source_records:
        raise RuntimeError("No matching source events found. Verify RUN_ID, LOG_STREAM, Region and log group.")

    present_ids = read_persisted_ids(table)
    missing = [record for record in source_records if record["correlationId"] not in present_ids]

    print(f"Region: {region}")
    print(f"Source events for run: {len(source_records)}")
    print(f"Already persisted IDs: {len(source_records) - len(missing)}")
    print(f"Missing events selected for recovery: {len(missing)}")
    print(f"Mode: {'EXECUTE' if args.execute else 'DRY RUN'}")
    if missing:
        print("First missing correlationIds:")
        for record in missing[:20]:
            print(f"  {record['correlationId']} ({record['service']})")

    if not args.execute:
        print("\nNo Lambda invocations were made. Re-run with --execute after restoring DynamoDB access and confirming retries have ended.")
        return 0

    if not missing:
        print("No missing events found; nothing to recover.")
        return 0

    account_id = sts.get_caller_identity()["Account"]
    total_batches = (len(missing) + args.batch_size - 1) // args.batch_size
    recovered_count = 0
    for batch_number, offset in enumerate(range(0, len(missing), args.batch_size), start=1):
        records = missing[offset:offset + args.batch_size]
        event = build_lambda_subscription_event(records, args.log_group, args.log_stream, account_id)
        invoke_batch(lam, args.function_name, event, batch_number)
        recovered_count += len(records)
        print(f"Submitted missing-event recovery batch {batch_number}/{total_batches}: {recovered_count}/{len(missing)} events")

    print("Manual recovery invocation pass complete.")
    print("Run reconcile_task0_run.py again to prove that every expected ID appears exactly once in the correct incident group.")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (BotoCoreError, ClientError, ValueError, RuntimeError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        raise SystemExit(1)
