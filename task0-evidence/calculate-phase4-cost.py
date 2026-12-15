#!/usr/bin/env python3
"""Deterministic Task 0 daily cost estimate using saved AWS Price List products."""
import json
from decimal import Decimal
from pathlib import Path

ROOT = Path(__file__).resolve().parent / 'phase4'
ASSUMPTIONS = {
    'region': 'af-south-1', 'productionEventsPerDay': 1_000_000,
    'eventSizeBytes': 512, 'eventsPerSubscriptionBatch': 500,
    'eventsPerIncidentGroup': 40, 'lambdaMemoryGB': Decimal('0.5'),
    'consistentReadRRUPerIncident': 1, 'writeWRUPerIncident': 40,
    'sqsRequestsPerRetainedPayload': 3, 'estimatedFailureDaysPerMonth': 1,
    'snsNotificationsPerFailureDay': 2,
    'exclusions': [
        'Failure retry and replay traffic except modeled SQS retained-payload operations',
        'Unmeasured incident row size; one consistent-read RRU per incident is assumed',
        'DynamoDB storage, log archival, log queries, and data transfer',
        'API Gateway, victim Lambda, diagnosis, UI hosting, and other shared application costs',
        'Costs already consumed by the account; historical spend is only a cross-check',
    ],
}

def products(filename):
    return [json.loads(item) for item in json.loads((ROOT / filename).read_text())['PriceList']]

def unit_price(items, usage_type, unit, begin_range='0'):
    for product in items:
        if product['product']['attributes'].get('usagetype') != usage_type:
            continue
        for offer in product['terms']['OnDemand'].values():
            for dimension in offer['priceDimensions'].values():
                if dimension['unit'] == unit and dimension['beginRange'] == begin_range:
                    return Decimal(dimension['pricePerUnit']['USD'])
    raise ValueError(f'Price not found: {usage_type} {unit} {begin_range}')

lambda_products = products('pricing-lambda-serverless.json') + products('pricing-lambda-duration.json')
ddb_products = products('pricing-dynamodb-units.json')
sqs_products = products('pricing-sqs-products.json')
cloudwatch_products = products('pricing-cloudwatch-af-south-1-page1.json')
sns_products = products('pricing-sns-af-south-1.json')
rates = {
    'lambdaRequestUsd': unit_price(lambda_products, 'AFS1-Request', 'Request'),
    'lambdaGBSecondUsd': unit_price(lambda_products, 'AFS1-Lambda-GB-Second', 'Lambda-GB-Second'),
    'ddbReadRRUUsd': unit_price(ddb_products, 'AFS1-ReadRequestUnits', 'ReadRequestUnits'),
    'ddbWriteWRUUsd': unit_price(ddb_products, 'AFS1-WriteRequestUnits', 'WriteRequestUnits'),
    'sqsRequestUsd': unit_price(sqs_products, 'AFS1-Requests-Tier1', 'Requests'),
    'cloudwatchLogGBUsd': unit_price(cloudwatch_products, 'AFS1-DataProcessing-Bytes', 'GB'),
    'cloudwatchMetricMonthUsd': unit_price(cloudwatch_products, 'AFS1-CW:MetricMonitorUsage', 'Metrics'),
    'cloudwatchAlarmMonthUsd': unit_price(cloudwatch_products, 'AFS1-CW:AlarmMonitorUsage', 'Alarms'),
    'snsRequestUsd': unit_price(sns_products, 'AFS1-Requests-Tier1', 'Requests', '1000000'),
    'snsEmailUsd': unit_price(sns_products, 'AFS1-DeliveryAttempts-SMTP', 'Notifications', '1000'),
}

n = Decimal(ASSUMPTIONS['productionEventsPerDay'])
duration_data = json.loads((ROOT / 'latency-lambda-duration.json').read_text())
duration_points = sorted(duration_data.get('Datapoints', []), key=lambda point: point['Timestamp'])
if len(duration_points) != 1 or not 0 < duration_points[0]['Average'] < 2000:
    raise ValueError('Expected exactly one valid measured Lambda Duration Average datapoint')
duration_point = duration_points[0]
ASSUMPTIONS['measuredLambdaDurationMs'] = Decimal(str(duration_point['Average']))
ASSUMPTIONS['measuredLambdaDurationSource'] = (
    f"latency-lambda-duration.json: {duration_point['Timestamp']} Average, "
    '100-event healthy Candidate B sample'
)
invocations = n / Decimal(ASSUMPTIONS['eventsPerSubscriptionBatch'])
groups = n / Decimal(ASSUMPTIONS['eventsPerIncidentGroup'])
log_gb = n * Decimal(ASSUMPTIONS['eventSizeBytes']) / Decimal(1024**3)
shared = {
    'lambdaRequestsUsd': invocations * rates['lambdaRequestUsd'],
    'lambdaDurationUsd': invocations * ASSUMPTIONS['lambdaMemoryGB'] * ASSUMPTIONS['measuredLambdaDurationMs'] / 1000 * rates['lambdaGBSecondUsd'],
    'dynamodbConsistentReadsUsd': groups * Decimal(ASSUMPTIONS['consistentReadRRUPerIncident']) * rates['ddbReadRRUUsd'],
    'dynamodbWritesUsd': groups * Decimal(ASSUMPTIONS['writeWRUPerIncident']) * rates['ddbWriteWRUUsd'],
    'cloudwatchLogIngestionUsd': log_gb * rates['cloudwatchLogGBUsd'],
}
failure_days = Decimal(ASSUMPTIONS['estimatedFailureDaysPerMonth'])
sqs_requests_per_failure_day = invocations * Decimal(ASSUMPTIONS['sqsRequestsPerRetainedPayload'])
a_extra = {'sqsRetainedPayloadOperationsUsd': sqs_requests_per_failure_day * rates['sqsRequestUsd'] * failure_days / 30}
b_extra = {
    'customMetricUsd': rates['cloudwatchMetricMonthUsd'] / 30,
    'standardAlarmUsd': rates['cloudwatchAlarmMonthUsd'] / 30,
    'snsEmailAndPublishUsd': (rates['snsRequestUsd'] + rates['snsEmailUsd']) * Decimal(ASSUMPTIONS['snsNotificationsPerFailureDay']) * failure_days / 30,
}
shared_total = sum(shared.values(), Decimal(0))
a_total = shared_total + sum(a_extra.values(), Decimal(0))
b_total = shared_total + sum(b_extra.values(), Decimal(0))

def serialize(value):
    if isinstance(value, Decimal):
        return f'{value:.10f}'
    raise TypeError(type(value))

report = {
    'estimateType': 'Forecast, not historical account spend', 'assumptions': ASSUMPTIONS,
    'priceListSources': ['pricing-lambda-serverless.json', 'pricing-lambda-duration.json', 'pricing-dynamodb-units.json', 'pricing-sqs-products.json', 'pricing-cloudwatch-af-south-1-page1.json', 'pricing-sns-af-south-1.json'],
    'rates': rates,
    'derivedUsage': {'lambdaInvocationsPerDay': invocations, 'incidentGroupsPerDay': groups, 'cloudwatchLogGBPerDay': log_gb, 'sqsRequestsPerFailureDay': sqs_requests_per_failure_day},
    'sharedDailyCosts': shared, 'candidateASpecificDailyCosts': a_extra, 'candidateBSpecificDailyCosts': b_extra,
    'estimatedDailySpendUsdCandidateA': a_total, 'estimatedDailySpendUsdCandidateB': b_total,
    'bothWithinFiveUsdPerDay': a_total <= 5 and b_total <= 5,
}
(ROOT / 'cost-estimate.json').write_text(json.dumps(report, indent=2, default=serialize) + '\n')
print(json.dumps({'candidateAUsdPerDay': f'{a_total:.6f}', 'candidateBUsdPerDay': f'{b_total:.6f}', 'sharedUsdPerDay': f'{shared_total:.6f}', 'logGBPerDay': f'{log_gb:.6f}', 'withinFiveUsdPerDay': report['bothWithinFiveUsdPerDay']}, indent=2))
