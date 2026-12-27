// For network_test.sh: stands for a stranger's server. Notes everything that reaches it, by HTTP,
// by a bare connection (preconnect) or by UDP (WebRTC). /hits is how the test reads the notes.
import { createSocket } from 'node:dgram';
import { createServer } from 'node:http';

const [port, udpPort] = process.argv.slice(2).map(Number);
const hits = new Set();
const answer = (request, response) => {
    const path = request.url.split('?')[0].slice(1);
    response.setHeader('access-control-allow-origin', '*');
    if (path === 'hits') return response.end(JSON.stringify([...hits]));
    if (path === 'forget') { hits.clear(); return response.end('ok'); }
    hits.add(path);
    response.end('ok');
};
const server = createServer(answer);
server.on('upgrade', (request, socket) => { hits.add(request.url.slice(1)); socket.destroy(); });
server.listen(port, '127.0.0.1');
// The next port takes bare connections (a preconnect asks for nothing), the ones around it UDP.
createServer().on('connection', () => hits.add('preconnect')).listen(port + 2, '127.0.0.1');
createSocket('udp4').on('message', () => hits.add('webrtc')).bind(udpPort);
createSocket('udp4').on('message', () => hits.add('nestedwebrtc')).bind(udpPort + 2);
