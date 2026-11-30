exports.handler = async (event) => {
  try {
    const path = event.rawPath || event.path || '/';
    const httpMethod = event.requestContext?.http?.method || event.httpMethod || 'GET';

    console.log(`Received ${httpMethod} ${path}`);

    // GET /hello - Health check
    if (path === '/hello' && httpMethod === 'GET') {
      return {
        statusCode: 200,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'The spirits are listening...' }),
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
