#!/usr/bin/env python3
"""Offline-testable validation and polling helpers for Task 0 runners."""
from __future__ import annotations

import argparse
import json
import os
import sys
from typing import Any


def deny_attached(role_name: str, policy_name: str, iam_client: Any) -> bool:
    """Check every inline-policy page instead of trusting a transient boolean."""
    paginator = iam_client.get_paginator('list_role_policies')
    return any(
        policy_name in page.get('PolicyNames', [])
        for page in paginator.paginate(RoleName=role_name)
    )


def expected_exhaustion_count(record: dict[str, Any]) -> int:
    """Three async attempts per publisher batch, not per incident group.

    The ingest handler stops at its first failed group in an invocation, so
    additional groups in that invocation do not produce exhaustion records.
    """
    total = int(record['publishedEvents'])
    batch_size = int(record['batchSize'])
    return 3 * ((total + batch_size - 1) // batch_size)


def source_event_count(log_group: str, stream: str, logs_client: Any) -> int:
    """Count every source event, including every CloudWatch Logs result page."""
    paginator = logs_client.get_paginator('filter_log_events')
    return sum(
        len(page.get('events', []))
        for page in paginator.paginate(logGroupName=log_group, logStreamNames=[stream])
    )


def require_access_denied(records: dict[str, Any]) -> int:
    events = records.get('events', [])
    if not events:
        raise ValueError('No AccessDenied record proves the intended DynamoDB failure')
    return len(events)


def complete_reconciliation(report: dict[str, Any], expected: int) -> None:
    for field in ('sourceEvents', 'missingCount', 'duplicateIdCount', 'wrongGroupCount'):
        if field not in report:
            raise ValueError(f'Reconciliation is missing {field}: {report}')
    if report['sourceEvents'] != expected:
        raise ValueError(f'Expected {expected} source events, observed {report["sourceEvents"]}')
    for field in ('missingCount', 'duplicateIdCount', 'wrongGroupCount'):
        if report[field] != 0:
            raise ValueError(f'{field} must be zero: {report}')


def validate_publisher_record(record: dict[str, Any], expected: int) -> None:
    if record['expectedEvents'] != expected or record['publishedEvents'] != expected:
        raise ValueError(f'Publisher record is incomplete: {record}')
    if record['runId'] != record['logStream']:
        raise ValueError(f'Publisher run ID and log stream differ: {record}')


def wait_for_access_denied(
    log_group: str, start_ms: int, destination: str,
    interval_seconds: int, attempts: int, logs_client: Any, sleep: Any,
) -> int:
    """Save complete CloudWatch denial evidence, waiting through log propagation."""
    paginator = logs_client.get_paginator('filter_log_events')
    for attempt in range(1, attempts + 1):
        events = []
        for page in paginator.paginate(
            logGroupName=log_group, startTime=start_ms, filterPattern='"AccessDenied"',
        ):
            events.extend(page.get('events', []))
        with open(destination, 'w', encoding='utf-8') as stream:
            json.dump({'events': events}, stream, indent=2)
            stream.write('\n')
        if events:
            print(f'Verified AccessDenied evidence: {len(events)} record(s)')
            return len(events)
        print(f'AccessDenied evidence pending: attempt {attempt}/{attempts}')
        sleep(interval_seconds)
    raise ValueError(f'No AccessDenied record observed after {attempts} attempts')


def load_published_record(publisher_log: str, expected: int) -> dict[str, Any]:
    """Return the exact completed run identified by one publisher output file."""
    with open(publisher_log, encoding='utf-8') as stream:
        locations = [
            line.strip().split(': ', 1)[1] for line in stream
            if line.startswith('Run information saved to: ')
        ]
    if len(locations) != 1:
        raise ValueError(f'Expected one run-info location, found {locations}')
    with open(locations[0], encoding='utf-8') as stream:
        record = json.load(stream)
    validate_publisher_record(record, expected)
    record['_runInfoPath'] = locations[0]
    return record


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    subcommands = parser.add_subparsers(dest='command', required=True)
    source = subcommands.add_parser('source-count')
    source.add_argument('log_group')
    source.add_argument('stream')
    source.add_argument('expected', type=int)
    expected = subcommands.add_parser('expected-exhaustions')
    expected.add_argument('path')
    wait_denied = subcommands.add_parser('wait-access-denied')
    wait_denied.add_argument('start_ms', type=int)
    wait_denied.add_argument('path')
    wait_denied.add_argument('log_group')
    wait_denied.add_argument('interval_seconds', type=int)
    wait_denied.add_argument('attempts', type=int)
    reconciliation = subcommands.add_parser('reconciliation')
    reconciliation.add_argument('path')
    reconciliation.add_argument('expected', type=int)
    publisher = subcommands.add_parser('publisher-record')
    publisher.add_argument('path')
    publisher.add_argument('expected', type=int)
    published_log = subcommands.add_parser('published-log')
    published_log.add_argument('path')
    published_log.add_argument('expected', type=int)
    deny = subcommands.add_parser('deny-attached')
    deny.add_argument('role_name')
    deny.add_argument('policy_name')
    args = parser.parse_args()
    if args.command == 'deny-attached':
        import boto3

        iam = boto3.client('iam', region_name=os.environ.get('AWS_REGION', 'af-south-1'))
        raise SystemExit(0 if deny_attached(args.role_name, args.policy_name, iam) else 1)
    if args.command == 'source-count':
        import boto3

        logs = boto3.client('logs', region_name=os.environ['AWS_REGION'])
        count = source_event_count(args.log_group, args.stream, logs)
        print(f'Source events visible: {count}/{args.expected}')
        if count != args.expected:
            raise ValueError(f'Source stream has {count} events; expected exactly {args.expected}')
        return 0
    if args.command == 'published-log':
        record = load_published_record(args.path, args.expected)
        print(record['_runInfoPath'])
        print(record['runId'])
        print(record['logStream'])
        return 0
    if args.command == 'wait-access-denied':
        import boto3
        import time

        logs = boto3.client('logs', region_name=os.environ['AWS_REGION'])
        wait_for_access_denied(
            args.log_group, args.start_ms, args.path,
            args.interval_seconds, args.attempts, logs, time.sleep,
        )
        return 0
    with open(args.path, encoding='utf-8') as stream:
        record = json.load(stream)
    if args.command == 'expected-exhaustions':
        print(expected_exhaustion_count(record))
    elif args.command == 'reconciliation':
        complete_reconciliation(record, args.expected)
    else:
        validate_publisher_record(record, args.expected)
    return 0


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except (OSError, ValueError, KeyError, TypeError, json.JSONDecodeError) as error:
        print(f'ERROR: {error}', file=sys.stderr)
        raise SystemExit(1)
