import { Socket } from 'node:net';

// Enhedstests bruger kun fixtures og injicerede fetch-funktioner.
// Stop ogsaa HTTP-klienter, der ikke bruger global fetch, foer netvaerket aabnes.
Socket.prototype.connect = function () {
  throw new Error('Netvaerk er deaktiveret i enhedstests. Brug en lokal mock.');
} as typeof Socket.prototype.connect;
globalThis.fetch = async () => {
  throw new Error('Netvaerk er deaktiveret i enhedstests. Injicer en fetch-mock.');
};
