#!/usr/bin/env python3
"""Reconcile one Task 0 publisher run against events stored in DynamoDB.

Required environment variables:
  RUN_ID      Exact run ID printed by publish_task0_events.py
  LOG_STREAM  Exact log stream printed by publish_task0_events.py

Optional environment variables:
  AWS_REGION  Verified deployment Region (CloudShell Region is used if omitted)
  LOG_GROUP   Source log group (default: /aws/lambda/ouija-victim-fn)
  TABLE_NAME  DynamoDB table (default: ouija-incidents)

The report is printed as JSON so it can be saved with tee or redirected to a file.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from collections import Counter
from typing import Any

import boto3
from botocore.exceptions import BotoCoreError, ClientError


def as_int(value: Any, field_name: str) -> int:
    try:
        return int(value)
    except (TypeError, ValueError) as exc:
        raise ValueError(f"Could not interpret {field_name}={value!r} as an integer") from exc


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run-id", default=os.environ.get("RUN_ID"), help="Publisher run ID")
    parser.add_argument("--log-stream", default=os.environ.get("LOG_STREAM"), help="Publisher log stream")
    parser.add_argument("--region", default=os.environ.get("AWS_REGION") or os.environ.get("AWS_DEFAULT_REGION"))
    parser.add_argument("--log-group", default=os.environ.get("LOG_GROUP", "/aws/lambda/ouija-victim-fn"))
    parser.add_argument("--table", default=os.environ.get("TABLE_NAME", "ouija-incidents"))
    parser.add_argument("--details", action="store_true", help="Include all missing, duplicate and wrong-group details")
    args = parser.parse_args()

    if not args.run_id or not args.log_stream:
        parser.error("Set RUN_ID and LOG_STREAM or supply --run-id and --log-stream.")

    session = boto3.Session()
    region = args.region or session.region_name
    if not region:
        parser.error("No AWS Region found. Set AWS_REGION to the verified deployment Region.")

    logs = boto3.client("logs", region_name=region)
    dynamodb = boto3.resource("dynamodb", region_name=region)
    table = dynamodb.Table(args.table)

    # Read source events from this run's dedicated log stream.
    source: dict[str, dict[str, Any]] = {}
    source_duplicate_ids: Counter[str] = Counter()
    paginator = logs.get_paginator("filter_log_events")
    for page in paginator.paginate(logGroupName=args.log_group, logStreamNames=[args.log_stream]):
        for record in page.get("events", []):
            try:
                payload = json.loads(record["message"])
            except (KeyError, TypeError, json.JSONDecodeError):
                continue
            correlation_id = payload.get("correlationId")
            if not isinstance(correlation_id, str) or not correlation_id.startswith(args.run_id):
                continue
            if correlation_id in source:
                source_duplicate_ids[correlation_id] += 1
                continue
            source[correlation_id] = {
                "service": payload.get("service", "unknown"),
                "timestamp": as_int(payload.get("timestamp", record.get("timestamp")), "source timestamp"),
                "sourceLogEventId": record.get("eventId"),
            }

    if not source:
        raise RuntimeError(
            f"No matching source events found. Check Region, log group, stream and RUN_ID: {args.log_stream}"
        )

    # Scan the entire incidents table; one DynamoDB row may contain many log events.
    stored_counts: Counter[str] = Counter()
    wrong_groups: list[dict[str, Any]] = []
    last_key = None
    while True:
        scan_args: dict[str, Any] = {
            "ProjectionExpression": "#pk, #sk, #service, #events",
            "ExpressionAttributeNames": {
                "#pk": "pk",
                "#sk": "sk",
                "#service": "service",
                "#events": "events",
            },
        }
        if last_key:
            scan_args["ExclusiveStartKey"] = last_key
        response = table.scan(**scan_args)

        for item in response.get("Items", []):
            item_pk = str(item.get("pk", ""))
            item_sk = str(item.get("sk", ""))
            item_service = str(item.get("service", "unknown"))
            events = item.get("events", []) or []
            if not isinstance(events, list):
                continue
            for stored_event in events:
                if not isinstance(stored_event, dict):
                    continue
                correlation_id = stored_event.get("correlationId")
                if correlation_id not in source:
                    continue
                stored_counts[correlation_id] += 1
                src = source[correlation_id]
                source_timestamp = src["timestamp"]
                expected_window = source_timestamp - (source_timestamp % 60_000)
                expected_pk = f"{src['service']}#{expected_window}"
                expected_sk = f"incident-{expected_window}"
                try:
                    stored_timestamp = as_int(stored_event.get("timestamp"), "stored event timestamp")
                except ValueError:
                    stored_timestamp = None

                if (
                    item_pk != expected_pk
                    or item_sk != expected_sk
                    or item_service != src["service"]
                    or stored_timestamp != source_timestamp
                ):
                    wrong_groups.append({
                        "correlationId": correlation_id,
                        "actualPK": item_pk,
                        "actualSK": item_sk,
                        "actualService": item_service,
                        "actualTimestamp": stored_timestamp,
                        "expectedPK": expected_pk,
                        "expectedSK": expected_sk,
                        "expectedService": src["service"],
                        "expectedTimestamp": source_timestamp,
                    })

        last_key = response.get("LastEvaluatedKey")
        if not last_key:
            break

    missing = sorted(set(source) - set(stored_counts))
    duplicates = {event_id: count for event_id, count in stored_counts.items() if count > 1}
    result: dict[str, Any] = {
        "region": region,
        "logGroup": args.log_group,
        "logStream": args.log_stream,
        "table": args.table,
        "runId": args.run_id,
        "sourceEvents": len(source),
        "sourceDuplicateIdCount": len(source_duplicate_ids),
        "persistedUniqueEvents": sum(1 for count in stored_counts.values() if count >= 1),
        "persistedEventOccurrences": sum(stored_counts.values()),
        "missingCount": len(missing),
        "duplicateIdCount": len(duplicates),
        "wrongGroupCount": len(wrong_groups),
        "firstMissingIds": missing[:20],
        "firstDuplicates": list(duplicates.items())[:20],
        "firstWrongGroups": wrong_groups[:10],
    }
    if args.details:
        result["missingIds"] = missing
        result["duplicates"] = duplicates
        result["wrongGroups"] = wrong_groups
        result["sourceDuplicateIds"] = dict(source_duplicate_ids)

    print(json.dumps(result, indent=2, default=str))
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (BotoCoreError, ClientError, ValueError, RuntimeError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        raise SystemExit(1)
