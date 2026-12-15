#!/usr/bin/env python3
"""Count all retry-exhaustion records, following every CloudWatch result page."""
import json
import os
import sys

import boto3

start_ms = int(sys.argv[1])
end_ms = int(sys.argv[2]) if len(sys.argv) > 2 else None
logs = boto3.client("logs", region_name=os.environ["AWS_REGION"])
arguments = {
    "logGroupName": os.environ["INGEST_LOG_GROUP"],
    "startTime": start_ms,
    "filterPattern": '"Failed to commit after 3 attempts"',
}
if end_ms is not None:
    arguments["endTime"] = end_ms
paginator = logs.get_paginator("filter_log_events")
count = sum(len(page.get("events", [])) for page in paginator.paginate(**arguments))
print(count)
