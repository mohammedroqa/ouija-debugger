#!/usr/bin/env python3
"""Collect and validate per-event Task0EventPersisted latency samples."""
import argparse
import csv
import json
import time
from pathlib import Path

import boto3


def percentile(values, fraction):
    position = (len(values) - 1) * fraction
    lower, upper = int(position), min(int(position) + 1, len(values) - 1)
    return values[lower] + (values[upper] - values[lower]) * (position - lower)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--candidate', choices=['a', 'b'], required=True)
    parser.add_argument('--run-info', required=True)
    parser.add_argument('--evidence-dir', required=True)
    args = parser.parse_args()
    info = json.load(open(args.run_info))
    root = Path(args.evidence_dir)
    logs = boto3.client('logs', region_name=info['region'])
    query = f'''fields correlationId, sourceTimestampMs, persistedAtMs
| filter type = "Task0EventPersisted"
| filter correlationId like /^{info["runId"]}-/
| fields (persistedAtMs - sourceTimestampMs) as latencyMs
| stats count() as observations,
        min(latencyMs) as minMs,
        pct(latencyMs, 50) as p50Ms,
        pct(latencyMs, 95) as p95Ms,
        max(latencyMs) as maxMs'''
    query_id = logs.start_query(
        logGroupName='OuijaStack-IngestLogs7327CBDC-GQ4pzn7kfACy',
        startTime=info['baseTimestampMs'] // 1000 - 60,
        endTime=int(time.time()) + 300,
        queryString=query,
    )['queryId']
    for attempt in range(36):
        result = logs.get_query_results(queryId=query_id)
        if result['status'] == 'Complete':
            break
        if result['status'] in {'Failed', 'Cancelled', 'Timeout'}:
            raise RuntimeError(f'Logs Insights status: {result["status"]}')
        time.sleep(10)
    else:
        raise RuntimeError('Logs Insights query did not complete')
    (root / f'latency-{args.candidate}-logs-insights.json').write_text(json.dumps(result, indent=2))
    summary = {item['field']: item['value'] for row in result['results'] for item in row}
    print(f'Logs Insights summary for Candidate {args.candidate.upper()}: {summary}')
    if int(summary.get('observations', 0)) != 100:
        raise RuntimeError(f'Expected 100 observations, found {summary}')

    paginator = logs.get_paginator('filter_log_events')
    observed = {}
    for page in paginator.paginate(
        logGroupName='OuijaStack-IngestLogs7327CBDC-GQ4pzn7kfACy',
        startTime=info['baseTimestampMs'],
        filterPattern='Task0EventPersisted',
    ):
        for record in page.get('events', []):
            try:
                event = json.loads(record['message'].split('\t', 3)[-1])
            except json.JSONDecodeError:
                continue
            if event.get('type') != 'Task0EventPersisted':
                continue
            correlation = event.get('correlationId', '')
            if not correlation.startswith(info['runId'] + '-'):
                continue
            latency = int(event['persistedAtMs']) - int(event['sourceTimestampMs'])
            observed.setdefault(correlation, latency)
    expected = []
    with open(info['manifest'], newline='') as stream:
        expected = [row['correlationId'] for row in csv.DictReader(stream)]
    assert len(expected) == 100
    assert set(expected) == set(observed), (len(expected), len(observed))
    values = sorted(observed.values())
    report = {
        'candidate': args.candidate,
        'runId': info['runId'],
        'logStream': info['logStream'],
        'observations': len(values),
        'minMs': values[0],
        'p50Ms': percentile(values, 0.5),
        'p95Ms': percentile(values, 0.95),
        'maxMs': values[-1],
        'allObservations': [{'correlationId': key, 'latencyMs': observed[key]} for key in sorted(observed)],
    }
    (root / f'latency-{args.candidate}-report.json').write_text(json.dumps(report, indent=2))
    (root / f'latency-{args.candidate}-manifest.csv').write_text(Path(info['manifest']).read_text())
    print(json.dumps({key: value for key, value in report.items() if key != 'allObservations'}, indent=2))
    assert report['maxMs'] < 2000, report


if __name__ == '__main__':
    main()
