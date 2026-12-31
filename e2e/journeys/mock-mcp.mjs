// #1411: serves `_mock_mcp_reply.mjs` on loopback for the `connections`
// walkthrough. `scripts/ci/run-journeys-isolated.sh` starts it, reads its address
// off the one line it prints, and stops it. An ephemeral port: no picture shows it.
import http from 'node:http';
import { mockMcpReply } from './_mock_mcp_reply.mjs';

const server = http.createServer((req, res) => {
  let text = '';
  req.setEncoding('utf8');
  req.on('data', (chunk) => (text += chunk));
  req.on('end', () => {
    let posted;
    try {
      posted = JSON.parse(text);
    } catch {
      posted = undefined;
    }
    const { status, body } = mockMcpReply({ method: req.method, authorization: req.headers.authorization, body: posted });
    res.writeHead(status, body ? { 'content-type': 'application/json' } : {});
    res.end(body ? JSON.stringify(body) : undefined);
  });
});

server.listen(0, '127.0.0.1', () => {
  console.log(`MOCK_MCP_BASE_URL=http://127.0.0.1:${server.address().port}`);
});
