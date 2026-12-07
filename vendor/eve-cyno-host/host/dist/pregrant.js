"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.preGrantable = preGrantable;
const permtext_1 = require("./permtext");
const KINDS = ['files', 'fit', 'windows', 'notifications', 'database'];
// What a pre-grant must never hide: the names fact of the windows lines and the "what it saves" clause of the files line (permtext.ts permLines).
/**
 * The pre-grant kinds whose own line, drawn from `whole` (the prompt's whole grant: the request with the new optional items off), exists and tells the user
 * nothing about names. Dynamic on purpose: a revoked way out (network, services) brings the names fact or the saved clause back, and the kind is asked again.
 */
function preGrantable(whole, ctx) {
    const lines = (0, permtext_1.permLines)(whole, { background: false, wasm: false, providers: ctx.providers, provides: ctx.provides, providerNames: id => id, characterCount: () => null, whole });
    return KINDS.filter(k => {
        const own = lines.filter(l => l.kind === k);
        return own.length > 0 && own.every(l => !l.detail.includes(permtext_1.NAMES_FACT.trim()) && !l.detail.includes(permtext_1.SAVED_CLAUSE_LEAD));
    });
}
