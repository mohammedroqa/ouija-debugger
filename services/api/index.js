import { DynamoDBDocumentClient, ScanCommand, GetCommand } from '@aws-sdk/lib-dynamodb';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';

const ddbClient = new DynamoDBClient({});
const ddb = require("@aws-sdk/client-dynamodb");
const ddbDocClient = require("@aws-sdk/lib-dynamodb");

interface Incident {
  pk: string;
  sk: string;
  service: string;
  firstSeen: string;
  lastSeen: string;
  status: string;
  events: any[];
  diagnosis?: {
    title: string;
    rootCause: string;
    suggestedFix: string;
    confidence: number;
  };
}

exports.handler = async(event: any, context: any): Promise<any> {
  try {
    const path = event.path || '/';
    const httpMethod = event.httpMethod || 'GET';

    console.log(`Received ${httpMethod} ${path}`);

    // GET /incidents - List all incidents
    if (path === '/incidents' && httpMethod === 'GET') {
      const scanParams = {
        TableName: process.env.INCIDENTS_TABLE_NAME,
        ProjectionExpression: 'pk, sk, service, firstSeen, lastSeen, status, #e, diagnosis',
        ExpressionAttributeNames: {
          '#e': 'events',
        },
      };

      const result = await ddbDocClient.send(new ScanCommand(scanParams));
      const items = result.Items as Incident[];

      // Transform for API response
      const incidents = items.map(item => ({
        incidentId: `${item.pk}#${item.sk}`,
        service: item.service,
        firstSeen: item.firstSeen,
        lastSeen: item.lastSeen,
        status: item.status,
        eventCount: item.events?.length || 0,
        diagnosis: item.diagnosis,
      }));

      return {
        statusCode: 200,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(incidents),
      };
    }

    // GET /incidents/{id} - Get single incident
    if (path.startsWith('/incidents/') && httpMethod === 'GET') {
      const incidentId = path.substring('/incidents/'.length);
      const parts = incidentId.split('#');
      
      if (parts.length !== 2) {
        return {
          statusCode: 400,
          body: JSON.stringify({ error: 'Invalid incident ID format' }),
        };
      }

      const getParams = {
        TableName: process.env.INCIDENTS_TABLE_NAME,
        Key: { pk: parts[0], sk: parts[1] },
      };

      const getItem = await ddbDocClient.send(new GetCommand(getParams));
      const incident = getItem.Item as Incident;

      if (!incident) {
        return {
          statusCode: 404,
          body: JSON.stringify({ error: 'Incident not found' }),
        };
      }

      return {
        statusCode: 200,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          incidentId: `${incident.pk}#${incident.sk}`,
          service: incident.service,
          firstSeen: incident.firstSeen,
          lastSeen: incident.lastSeen,
          status: incident.status,
          eventCount: incident.events?.length || 0,
          events: incident.events?.slice(0, 10), // Limit for response size
          diagnosis: incident.diagnosis,
        }),
      };
    }

    // POST /incidents/{id}/diagnose - Trigger diagnosis
    if (path.startsWith('/incidents/') && path.endsWith('/diagnose') && httpMethod === 'POST') {
      const incidentId = path.substring('/incidents/'.length, path.length - '/diagnose'.length);
      
      // Invoke diagnose Lambda
      const lambda = require('@aws-sdk/client-lambda');
      const lambdaClient = new lambda.LambdaClient({});
      
      const invokeParams = {
        FunctionName: process.env.DIAGNOSE_FUNCTION_NAME,
        InvocationType: 'RequestResponse',
        Payload: JSON.stringify({
          pathParameters: { id: incidentId },
        }),
      };

      const invokeResult = await lambdaClient.invoke(invokeParams);
      const payload = JSON.parse(new TextDecoder().decode(invokeResult.Payload));

      return {
        statusCode: payload.statusCode || 200,
        headers: { 'Content-Type': 'application/json' },
        body: payload.body || '{}',
      };
    }

    // Not found
    return {
      statusCode: 404,
      body: JSON.stringify({ error: 'Not found' }),
    };
  } catch (err) {
    console.error('Error handling request:', err);
    return {
      statusCode: 500,
      body: JSON.stringify({ error: 'Internal server error' }),
    };
  }
}
