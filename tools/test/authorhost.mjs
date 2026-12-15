// Test fixture, preloaded with `node --import` into the tool under test: the name `author.test` resolves to a public address and its
// https GETs go to the plain-http server on 127.0.0.1:$AUTHOR_PORT. The tool's own download (tools/lib/archives.mjs downloadArchive) takes
// no test hooks, so this is the one way a subprocess reaches a local "author URL". Every other host is left alone.
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';

export const AUTHOR_HOST = 'author.test';
const lookup = dns.promises.lookup.bind(dns.promises);
dns.promises.lookup = async (host, ...rest) => (host === AUTHOR_HOST ? [{ address: '93.184.216.34', family: 4 }] : lookup(host, ...rest));
const request = https.request.bind(https);
https.request = (opts, ...rest) => (opts?.hostname === AUTHOR_HOST
  ? http.request({ host: '127.0.0.1', port: Number(process.env.AUTHOR_PORT), path: opts.path, method: opts.method, headers: opts.headers })
  : request(opts, ...rest));
