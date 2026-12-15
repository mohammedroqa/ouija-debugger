#!/usr/bin/env python3
"""Publish identifiable synthetic ERROR records into the Task 0 source log group.

The CloudWatch Logs subscription filter forwards these records to ouija-ingest-fn.
This intentionally writes to the victim Lambda's log group so the subscription path
is exercised without calling the synchronous /simulate route.

Environment variables:
  AWS_REGION       Verified deployment Region (CloudShell Region is used if omitted)
  LOG_GROUP        Source log group (default: /aws/lambda/ouija-victim-fn)
  TOTAL_EVENTS     Number of events to publish (default: 1)
  RUN_LABEL        Run label, e.g. task0-baseline, task0-a, task0-b
  BATCH_SIZE       CloudWatch Logs events per PutLogEvents call (default: 500)
  EVENTS_PER_SERVICE (default: 40)
"""

from __future__ import annotations

import csv
import json
import os
import sys
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import boto3
from botocore.exceptions import BotoCoreError, ClientError


def positive_int_env(name: str, default: int) -> int:
    raw = os.environ.get(name, str(default))
    try:
        value = int(raw)
    except ValueError as exc:
        raise ValueError(f"{name} must be a positive integer; received {raw!r}") from exc
    if value < 1:
        raise ValueError(f"{name} must be at least 1; received {value}")
    return value


def put_log_events_with_retry(logs: Any, log_group: str, log_stream: str, batch: list[dict[str, Any]]) -> dict[str, Any]:
    """Retry transient HTTP 408 responses with bounded exponential backoff."""
    for attempt in range(5):
        try:
            return logs.put_log_events(
                logGroupName=log_group,
                logStreamName=log_stream,
                logEvents=batch,
            )
        except ClientError as exc:
            status = exc.response.get("ResponseMetadata", {}).get("HTTPStatusCode")
            if status != 408 or attempt == 4:
                raise
            delay_seconds = 2 ** attempt
            print(f"CloudWatch returned HTTP 408; retrying in {delay_seconds} seconds (attempt {attempt + 2}/5)")
            time.sleep(delay_seconds)
    raise RuntimeError("CloudWatch PutLogEvents retry loop ended unexpectedly")


def main() -> int:
    session = boto3.Session()
    region = os.environ.get("AWS_REGION") or os.environ.get("AWS_DEFAULT_REGION") or session.region_name
    if not region:
        raise RuntimeError("No AWS Region found. Set AWS_REGION to the verified deployment Region.")

    log_group = os.environ.get("LOG_GROUP", "/aws/lambda/ouija-victim-fn")
    total_events = positive_int_env("TOTAL_EVENTS", 1)
    batch_size = min(positive_int_env("BATCH_SIZE", 500), 10_000)
    events_per_service = positive_int_env("EVENTS_PER_SERVICE", 40)
    run_label = os.environ.get("RUN_LABEL", "task0-baseline-canary").strip()
    if not run_label or any(ch.isspace() for ch in run_label):
        raise ValueError("RUN_LABEL must be non-empty and contain no whitespace.")

    logs = boto3.client("logs", region_name=region)
    run_stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    run_id = f"{run_label}-{run_stamp}-{uuid.uuid4().hex[:6]}"
    log_stream = run_id

    manifest_path = Path.home() / f"{run_id}-expected-events.csv"
    run_info_path = Path.home() / f"{run_id}-run-info.json"
    base_timestamp_ms = int(time.time() * 1000)

    print("Task 0 CloudWatch Logs publisher")
    print(f"Region: {region}")
    print(f"Source log group: {log_group}")
    print(f"Run ID / log stream: {run_id}")
    print(f"Events: {total_events}; batch size: {batch_size}; events per service: {events_per_service}")

    try:
        logs.create_log_stream(logGroupName=log_group, logStreamName=log_stream)
    except (BotoCoreError, ClientError) as exc:
        raise RuntimeError(f"Could not create log stream {log_stream!r} in {log_group!r}: {exc}") from exc

    sent = 0
    try:
        with manifest_path.open("w", newline="", encoding="utf-8") as manifest_file:
            writer = csv.writer(manifest_file)
            writer.writerow(["correlationId", "service", "timestampMs"])

            for batch_start in range(0, total_events, batch_size):
                batch: list[dict[str, Any]] = []
                batch_end = min(batch_start + batch_size, total_events)

                for zero_based_index in range(batch_start, batch_end):
                    sequence = zero_based_index + 1
                    correlation_id = f"{run_id}-{sequence:05d}"
                    service_index = zero_based_index // events_per_service
                    service = f"{run_id}-svc-{service_index:03d}"
                    # Millisecond increments preserve ordering while keeping the
                    # 40 events for a service close together for the 60-second grouping test.
                    event_timestamp = base_timestamp_ms + sequence

                    application_log = {
                        "message": f"Task 0 identifiable test event {correlation_id}",
                        "level": "ERROR",
                        "service": service,
                        "correlationId": correlation_id,
                        "timestamp": event_timestamp,
                        "stack": "Synthetic Task 0 test event - no real application failure",
                    }
                    message = json.dumps(application_log, separators=(",", ":"))
                    batch.append({"timestamp": event_timestamp, "message": message})
                    writer.writerow([correlation_id, service, event_timestamp])

                # Flush the manifest before sending so partial-run source IDs remain available
                # if a later PutLogEvents call fails.
                manifest_file.flush()
                response = put_log_events_with_retry(logs, log_group, log_stream, batch)
                rejected = response.get("rejectedLogEventsInfo")
                if rejected:
                    raise RuntimeError(
                        "CloudWatch rejected one or more events in this batch. "
                        f"rejectedLogEventsInfo={json.dumps(rejected)}"
                    )

                sent += len(batch)
                print(f"Published {sent}/{total_events} events")

    except Exception:
        print(
            f"Publishing stopped after {sent} accepted events. Partial manifest: {manifest_path}",
            file=sys.stderr,
        )
        raise

    run_info = {
        "region": region,
        "logGroup": log_group,
        "logStream": log_stream,
        "runId": run_id,
        "expectedEvents": total_events,
        "publishedEvents": sent,
        "batchSize": batch_size,
        "eventsPerService": events_per_service,
        "baseTimestampMs": base_timestamp_ms,
        "manifest": str(manifest_path),
        "createdAtUtc": datetime.now(timezone.utc).isoformat(),
    }
    run_info_path.write_text(json.dumps(run_info, indent=2), encoding="utf-8")

    print("\nPUBLISH COMPLETE")
    print(json.dumps(run_info, indent=2))
    print(f"Run information saved to: {run_info_path}")
    return 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except (BotoCoreError, ClientError, ValueError, RuntimeError) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        raise SystemExit(1)
