// LABORATORIO: o modulo ssh2 e SUBSTITUIDO por este stub. Qualquer tentativa de abrir SSH falha na hora (prova de que o laboratorio nao tem SSH).
class Client {
  constructor() {
    throw new Error('SSH DESABILITADO NO LABORATORIO (ssh2 substituido por stub)');
  }
}
module.exports = new Proxy({ Client, utils: {} }, { get: (t, p) => (p in t ? t[p] : undefined) });
