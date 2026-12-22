"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.ipv6Bytes = ipv6Bytes;
exports.embedded4 = embedded4;
exports.isGlobalUnicast = isGlobalUnicast;
exports.isTeredo = isTeredo;
// Which IP addresses are global unicast (the public internet) and which belong to this computer or a local network. Pure, no Electron: the egress
// proxy judges every address it connects to with it (egress.ts), and the manifest parser the IP literals of `permissions.network` (manifest.ts), so the
// two cannot disagree. It lives here, not in egress.ts, because main's require graph must never reach egress.ts (PK-egress-not-in-main).
const node_net_1 = __importDefault(require("node:net"));
const nonGlobal4 = new node_net_1.default.BlockList();
for (const [a, p] of [
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
    ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
    ['224.0.0.0', 4], ['240.0.0.0', 4], // multicast; reserved, which also holds the limited broadcast 255.255.255.255
])
    nonGlobal4.addSubnet(a, p, 'ipv4');
// 16 bytes of an IPv6 text address (handles '::' and an embedded dotted quad), or null.
function ipv6Bytes(ip) {
    if (!node_net_1.default.isIPv6(ip))
        return null;
    let s = ip.split('%')[0];
    const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(s)?.[1];
    if (dotted) {
        const o = dotted.split('.').map(Number);
        s = s.slice(0, s.length - dotted.length) + ((o[0] << 8) | o[1]).toString(16) + ':' + ((o[2] << 8) | o[3]).toString(16);
    }
    const [head, tail] = s.split('::');
    const h = head ? head.split(':') : [];
    const t = tail === undefined ? [] : tail ? tail.split(':') : [];
    const groups = tail === undefined ? h : [...h, ...Array(8 - h.length - t.length).fill('0'), ...t];
    if (groups.length !== 8)
        return null;
    return groups.flatMap(g => { const n = parseInt(g, 16); return [n >> 8, n & 255]; });
}
// The IPv4 address inside an IPv6 one (mapped ::ffff:0:0/96, compatible ::/96, NAT64 64:ff9b::/96, 6to4 2002::/16), or null.
function embedded4(b) {
    const v4 = (o) => `${b[o]}.${b[o + 1]}.${b[o + 2]}.${b[o + 3]}`;
    const zero = (from, to) => b.slice(from, to).every(x => x === 0);
    if (zero(0, 10) && b[10] === 0xff && b[11] === 0xff)
        return v4(12); // ::ffff:a.b.c.d
    if (zero(0, 12))
        return v4(12); // ::/96 (also :: and ::1)
    if (b[0] === 0 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && zero(4, 12))
        return v4(12); // 64:ff9b::/96
    if (b[0] === 0x20 && b[1] === 0x02)
        return v4(2); // 2002::/16
    return null;
}
// True only for a global unicast address. IPv4 inside IPv6 is judged as the IPv4 address it carries.
function isGlobalUnicast(ip) {
    if (node_net_1.default.isIPv4(ip))
        return !nonGlobal4.check(ip, 'ipv4');
    const b = ipv6Bytes(ip);
    if (!b)
        return false;
    const v4 = embedded4(b);
    if (v4)
        return isGlobalUnicast(v4);
    if ((b[0] & 0xe0) !== 0x20)
        return false; // only 2000::/3 is global unicast
    if (b[0] === 0x20 && b[1] === 0x01 && ((b[2] === 0x0d && b[3] === 0xb8) || (b[2] === 0 && b[3] === 0)))
        return false; // documentation, Teredo
    if (b[0] === 0x3f && b[1] === 0xff && (b[2] & 0xf0) === 0)
        return false; // 3fff::/20 documentation
    return true;
}
// 2001::/32: a tunnel to a host on the public internet. Not global unicast above, but plain text to it would leave the local network.
function isTeredo(ip) {
    const b = ipv6Bytes(ip);
    return !!b && b[0] === 0x20 && b[1] === 0x01 && b[2] === 0 && b[3] === 0;
}
