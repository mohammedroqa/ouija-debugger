exports.handler = async (event) => {
  try {
    const path = event.rawPath || event.path || '/';
    const httpMethod = event.requestContext?.http?.method || event.httpMethod || 'GET';

    console.log(`Received ${httpMethod} ${path}`);

    // GET /health or /victim/health - Health check
    if ((path === '/health' || path === '/victim/health') && httpMethod === 'GET') {
      return {
        statusCode: 200,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'healthy', service: 'ouija-victim' }),
      };
    }

    // POST /break or /victim/break - Trigger error
    if ((path === '/break' || path === '/victim/break') && httpMethod === 'POST') {
      const body = typeof event.body === 'string' ? JSON.parse(event.body) : event.body || {};
      
      const errorData = {
        message: body.message || 'Test error',
        level: body.level || 'ERROR',
        service: body.service || 'ouija-victim',
        correlationId: body.correlationId || `req-${Date.now()}`,
        timestamp: body.timestamp || new Date().toISOString(),
        stack: body.stack || `Error: ${body.message}\n    at triggerError()`,
      };

      // Log to CloudWatch (will be captured by subscription filter)
      console.error(JSON.stringify(errorData));

      return {
        statusCode: 200,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status: 'error-logged',
          correlationId: errorData.correlationId,
          timestamp: errorData.timestamp,
        }),
      };
    }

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
};
