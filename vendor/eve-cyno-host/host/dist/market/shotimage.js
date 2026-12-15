"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.sniffShot = sniffShot;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_MAX_SIDE = 0x7fffffff;
const VP8X_ANIMATION = 0x02;
const fourcc = (b, at) => b.toString('latin1', at, at + 4);
const sides = (type, width, height) => (width > 0 && height > 0 ? { type, width, height } : null);
function sniffPng(b) {
    // Signature (8), IHDR length and type (8), IHDR data (13), IHDR CRC (4).
    if (b.length < 33 || b.readUInt32BE(8) !== 13 || fourcc(b, 12) !== 'IHDR')
        return null;
    const width = b.readUInt32BE(16), height = b.readUInt32BE(20);
    if (width > PNG_MAX_SIDE || height > PNG_MAX_SIDE)
        return null;
    // Each step moves at least 12 bytes forward, so the walk ends within b.length / 12 steps.
    for (let at = 33; at + 8 <= b.length;) {
        const length = b.readUInt32BE(at), type = fourcc(b, at + 4);
        if (at + 12 + length > b.length)
            return null;
        if (type === 'acTL')
            return null;
        if (type === 'IDAT')
            return sides('png', width, height);
        at += 12 + length;
    }
    return null;
}
function sniffWebp(b) {
    // RIFF header (12) and the first chunk's type and size (8).
    if (b.length < 20 || fourcc(b, 8) !== 'WEBP' || b.readUInt32LE(4) !== b.length - 8)
        return null;
    const chunk = fourcc(b, 12), size = b.readUInt32LE(16);
    if (20 + size > b.length)
        return null;
    if (chunk === 'VP8 ') {
        // Frame tag (3; bit 0 is the frame type, 0 = key frame), start code (3), then width and height: 14 bits each, the top two bits are the scale.
        if (size < 10 || (b[20] & 1) !== 0 || b[23] !== 0x9d || b[24] !== 0x01 || b[25] !== 0x2a)
            return null;
        return sides('webp', b.readUInt16LE(26) & 0x3fff, b.readUInt16LE(28) & 0x3fff);
    }
    if (chunk === 'VP8L') {
        // Signature, then 32 bits: width - 1 (14), height - 1 (14), alpha (1), version (3, must be 0).
        if (size < 5 || b[20] !== 0x2f)
            return null;
        const bits = b.readUInt32LE(21);
        if (bits >>> 29 !== 0)
            return null;
        return sides('webp', (bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
    }
    if (chunk === 'VP8X') {
        // Flags (1), reserved (3), canvas width - 1 (24), canvas height - 1 (24).
        if (size !== 10 || (b[20] & VP8X_ANIMATION) !== 0)
            return null;
        return sides('webp', b.readUIntLE(24, 3) + 1, b.readUIntLE(27, 3) + 1);
    }
    return null;
}
/** The type and sides a screenshot's header declares, or null when it is not a well-formed still PNG or WebP header. Never throws. */
function sniffShot(bytes) {
    if (bytes.length >= 8 && bytes.subarray(0, 8).equals(PNG_SIGNATURE))
        return sniffPng(bytes);
    if (bytes.length >= 4 && fourcc(bytes, 0) === 'RIFF')
        return sniffWebp(bytes);
    return null;
}
