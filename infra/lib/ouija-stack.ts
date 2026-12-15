import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as apigw from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as ddb from 'aws-cdk-lib/aws-dynamodb';
import * as logsDest from 'aws-cdk-lib/aws-logs-destinations';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as path from 'path';

export class OuijaStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props?: cdk.StackProps) {
    super(scope, id, props);

    // DynamoDB table for incidents
    const incidentsTable = new ddb.Table(this, 'OuijaIncidents', {
      tableName: 'ouija-incidents',
      partitionKey: { name: 'pk', type: ddb.AttributeType.STRING },
      sortKey: { name: 'sk', type: ddb.AttributeType.STRING },
      billingMode: ddb.BillingMode.PAY_PER_REQUEST,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
      pointInTimeRecoverySpecification: {
        pointInTimeRecoveryEnabled: false,
      },
      encryption: ddb.TableEncryption.DEFAULT,
    });

    // Add Global Secondary Index
    incidentsTable.addGlobalSecondaryIndex({
      indexName: 'service-status-index',
      partitionKey: { name: 'service', type: ddb.AttributeType.STRING },
      sortKey: { name: 'lastSeen', type: ddb.AttributeType.STRING },
    });

    // ==================== HELLO FUNCTION ====================
    const hello = new lambda.Function(this, 'HelloFn', {
      functionName: 'ouija-hello-fn',
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset(path.join(__dirname, '../../services/hello')),
      memorySize: 256,
      timeout: cdk.Duration.seconds(5),
      logGroup: new logs.LogGroup(this, 'HelloLogs', {
        retention: logs.RetentionDays.ONE_WEEK,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      }),
    });

    // ==================== VICTIM FUNCTION ====================
    const victim = new lambda.Function(this, 'VictimFn', {
      functionName: 'ouija-victim-fn',
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset(path.join(__dirname, '../../services/victim')),
      memorySize: 256,
      timeout: cdk.Duration.seconds(10),
      logGroup: new logs.LogGroup(this, 'VictimLogs', {
        retention: logs.RetentionDays.ONE_WEEK,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      }),
    });

    // Task 0 Candidate A uses the Lambda DLQ; Candidate B keeps the queue but detaches it.
    const ingestDlq = new sqs.Queue(this, 'IngestDlq', {
      queueName: 'ouija-ingest-dlq',
      retentionPeriod: cdk.Duration.days(4),
      visibilityTimeout: cdk.Duration.seconds(300),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });
    const enableIngestDlq = ['true', true].includes(this.node.tryGetContext('enableIngestDlq'));
    // ==================== INGEST FUNCTION ====================
    // Temporarily allow deployment below the account's 10-execution unreserved buffer.
    // Remove this context flag once the account concurrency quota is increased.
    const disableIngestReservedConcurrency = ['true', true].includes(
      this.node.tryGetContext('disableIngestReservedConcurrency'),
    );
    const ingest = new lambda.Function(this, 'IngestFn', {
      functionName: 'ouija-ingest-fn',
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset(path.join(__dirname, '../../services/ingest/dist')),
      memorySize: 512,
      timeout: cdk.Duration.seconds(10),
      logGroup: new logs.LogGroup(this, 'IngestLogs', {
        retention: logs.RetentionDays.ONE_WEEK,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      }),
      deadLetterQueue: enableIngestDlq ? ingestDlq : undefined,
      retryAttempts: 2,
      maxEventAge: cdk.Duration.hours(4),
      environment: {
        INCIDENTS_TABLE_NAME: incidentsTable.tableName,
      },
    });
    if (!disableIngestReservedConcurrency) {
      const ingestResource = ingest.node.defaultChild as lambda.CfnFunction;
      ingestResource.reservedConcurrentExecutions = 5;
    }
    incidentsTable.grantReadWriteData(ingest);
    ingestDlq.grantSendMessages(ingest);
    ingest.addToRolePolicy(new cdk.aws_iam.PolicyStatement({
      actions: ['cloudwatch:PutMetricData'],
      resources: ['*'],
      conditions: { StringEquals: { 'cloudwatch:namespace': 'Ouija/Ingestion' } },
    }));

    // ==================== DIAGNOSE FUNCTION ====================
    // Uses simulated LLM feedback instead of Bedrock
    // No reserved concurrency (diagnose function is simple, no external API calls)
    const diagnose = new lambda.Function(this, 'DiagnoseFn', {
      functionName: 'ouija-diagnose-fn',
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset(path.join(__dirname, '../../services/diagnose/dist')),
      memorySize: 256,
      timeout: cdk.Duration.seconds(10),
      logGroup: new logs.LogGroup(this, 'DiagnoseLogs', {
        retention: logs.RetentionDays.ONE_WEEK,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      }),
      environment: {
        INCIDENTS_TABLE_NAME: incidentsTable.tableName,
      },
    });
    incidentsTable.grantReadWriteData(diagnose);

    // ==================== API FUNCTION ====================
    const api = new lambda.Function(this, 'ApiFn', {
      functionName: 'ouija-api-fn',
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset(path.join(__dirname, '../../services/api/dist')),
      memorySize: 256,
      timeout: cdk.Duration.seconds(10),
      logGroup: new logs.LogGroup(this, 'ApiLogs', {
        retention: logs.RetentionDays.ONE_WEEK,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      }),
      environment: {
        INCIDENTS_TABLE_NAME: incidentsTable.tableName,
        DIAGNOSE_FUNCTION_NAME: diagnose.functionName,
      },
    });
    incidentsTable.grantReadData(api);
    diagnose.grantInvoke(api);

    // ==================== API GATEWAY ====================
    const apiGateway = new apigw.HttpApi(this, 'OuijaApi', {
      apiName: 'ouija-api',
      corsPreflight: {
        allowOrigins: ['*'],
        allowMethods: [
          apigw.CorsHttpMethod.GET,
          apigw.CorsHttpMethod.POST,
        ],
      },
    });

    // Routes
    apiGateway.addRoutes({
      path: '/hello',
      methods: [apigw.HttpMethod.GET],
      integration: new HttpLambdaIntegration('HelloIntegration', hello),
    });

    apiGateway.addRoutes({
      path: '/victim/break',
      methods: [apigw.HttpMethod.POST],
      integration: new HttpLambdaIntegration('VictimIntegration', victim),
    });

    apiGateway.addRoutes({
      path: '/incidents',
      methods: [apigw.HttpMethod.GET],
      integration: new HttpLambdaIntegration('ApiListIntegration', api),
    });

    apiGateway.addRoutes({
      path: '/incidents/{id}',
      methods: [apigw.HttpMethod.GET],
      integration: new HttpLambdaIntegration('ApiGetIntegration', api),
    });

    apiGateway.addRoutes({
      path: '/incidents/{id}/diagnose',
      methods: [apigw.HttpMethod.POST],
      integration: new HttpLambdaIntegration('DiagnoseIntegration', diagnose),
    });

    // ==================== SIMULATE FUNCTION ====================
    const simulate = new lambda.Function(this, 'SimulateFn', {
      functionName: 'ouija-simulate-fn',
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset(path.join(__dirname, '../../services/simulate/dist')),
      memorySize: 256,
      timeout: cdk.Duration.seconds(15),
      logGroup: new logs.LogGroup(this, 'SimulateLogs', {
        retention: logs.RetentionDays.ONE_WEEK,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      }),
      environment: {
        INGEST_FUNCTION_NAME: ingest.functionName,
      },
    });
    ingest.grantInvoke(simulate);

    apiGateway.addRoutes({
      path: '/simulate',
      methods: [apigw.HttpMethod.POST],
      integration: new HttpLambdaIntegration('SimulateIntegration', simulate),
    });

    // ==================== CLOUDWATCH SUBSCRIPTION FILTER ====================
    // Use the log group created by the victim function
    const victimLogGroup = victim.logGroup;
    victimLogGroup.addSubscriptionFilter('IngestSubscription', {
      filterPattern: logs.FilterPattern.anyTerm('ERROR', 'FATAL', 'WARN'),
      destination: new logsDest.LambdaDestination(ingest),
    });

    // ==================== OUTPUTS ====================
    new cdk.CfnOutput(this, 'ApiUrl', {
      value: apiGateway.apiEndpoint,
    });
    new cdk.CfnOutput(this, 'IngestDlqUrl', { value: ingestDlq.queueUrl });
    new cdk.CfnOutput(this, 'IngestDlqArn', { value: ingestDlq.queueArn });
  }
}
