import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as apigw from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as ddb from 'aws-cdk-lib/aws-dynamodb';
import * as logsDest from 'aws-cdk-lib/aws-logs-destinations';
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
      pointInTimeRecovery: false,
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

    // ==================== INGEST FUNCTION ====================
    const ingest = new lambda.Function(this, 'IngestFn', {
      functionName: 'ouija-ingest-fn',
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset(path.join(__dirname, '../../services/ingest')),
      memorySize: 512,
      timeout: cdk.Duration.seconds(10),
      logGroup: new logs.LogGroup(this, 'IngestLogs', {
        retention: logs.RetentionDays.ONE_WEEK,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      }),
      environment: {
        INCIDENTS_TABLE_NAME: incidentsTable.tableName,
      },
    });
    incidentsTable.grantWriteData(ingest);

    // ==================== API FUNCTION ====================
    const api = new lambda.Function(this, 'ApiFn', {
      functionName: 'ouija-api-fn',
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset(path.join(__dirname, '../../services/api')),
      memorySize: 256,
      timeout: cdk.Duration.seconds(10),
      logGroup: new logs.LogGroup(this, 'ApiLogs', {
        retention: logs.RetentionDays.ONE_WEEK,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      }),
      environment: {
        INCIDENTS_TABLE_NAME: incidentsTable.tableName,
      },
    });
    incidentsTable.grantReadData(api);

    // ==================== DIAGNOSE FUNCTION ====================
    const diagnose = new lambda.Function(this, 'DiagnoseFn', {
      functionName: 'ouija-diagnose-fn',
      runtime: lambda.Runtime.NODEJS_24_X,
      handler: 'index.handler',
      code: lambda.Code.fromAsset(path.join(__dirname, '../../services/diagnose')),
      memorySize: 512,
      timeout: cdk.Duration.seconds(25),
      logGroup: new logs.LogGroup(this, 'DiagnoseLogs', {
        retention: logs.RetentionDays.ONE_WEEK,
        removalPolicy: cdk.RemovalPolicy.DESTROY,
      }),
      environment: {
        INCIDENTS_TABLE_NAME: incidentsTable.tableName,
        BEDROCK_MODEL_ID: 'amazon.nova-pro-v1:0',
      },
    });
    incidentsTable.grantWriteData(diagnose);

    // Bedrock permissions for diagnose function
    diagnose.addToRolePolicy(new cdk.aws_iam.PolicyStatement({
      actions: ['bedrock:Converse'],
      resources: ['*'],
    }));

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
      code: lambda.Code.fromAsset(path.join(__dirname, '../../services/simulate')),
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
      filterPattern: logs.FilterPattern.allTerms('ERROR', 'FATAL', 'WARN'),
      destination: new logsDest.LambdaDestination(ingest),
    });

    // ==================== OUTPUTS ====================
    new cdk.CfnOutput(this, 'ApiUrl', {
      value: apiGateway.apiEndpoint,
    });
  }
}
