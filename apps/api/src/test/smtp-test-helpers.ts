// A mail server on a loopback port for tests of what Eigen does when a relay refuses. It takes every message, and
// refuses the recipients a test names with the reply it gives, or every connection past a limit, as Postfix does.

type Session = { rest: string; inData: boolean; to: string[] };

export type SmtpServer = {
    port: number;
    // The reply for each refused recipient, such as a 550.
    refuse: Map<string, string>;
    maxConnections: number;
    // Every recipient of a message the server took.
    received: string[];
    stop: () => void;
};

export function startSmtpServer(): SmtpServer {
    let open = 0;
    const listener = Bun.listen<Session>({
        hostname: '127.0.0.1',
        port: 0,
        socket: {
            open(socket) {
                socket.data = { rest: '', inData: false, to: [] };
                open++;
                if (open > server.maxConnections) {
                    socket.end('421 4.7.0 Error: too many connections\r\n');
                } else {
                    socket.write('220 test ESMTP\r\n');
                }
            },
            close() {
                open--;
            },
            data(socket, bytes) {
                const session = socket.data;
                const lines = (session.rest + bytes.toString()).split('\r\n');
                session.rest = lines.pop() ?? '';
                for (const line of lines) {
                    if (session.inData) {
                        if (line === '.') {
                            session.inData = false;
                            server.received.push(...session.to);
                            socket.write('250 2.0.0 Queued\r\n');
                        }
                        continue;
                    }
                    const rcpt = /^RCPT TO:<([^>]*)>/i.exec(line);
                    if (rcpt) {
                        const refusal = server.refuse.get(rcpt[1]);
                        if (!refusal) session.to.push(rcpt[1]);
                        socket.write(`${refusal ?? '250 2.1.5 Ok'}\r\n`);
                    } else if (/^DATA/i.test(line)) {
                        session.inData = true;
                        socket.write('354 End data with <CR><LF>.<CR><LF>\r\n');
                    } else if (/^QUIT/i.test(line)) {
                        socket.end('221 2.0.0 Bye\r\n');
                    } else {
                        socket.write('250 Ok\r\n');
                    }
                }
            },
        },
    });
    const server: SmtpServer = {
        port: listener.port,
        refuse: new Map(),
        maxConnections: Number.POSITIVE_INFINITY,
        received: [],
        stop: () => listener.stop(true),
    };
    return server;
}
