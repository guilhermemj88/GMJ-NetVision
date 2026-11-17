import { SshCredentialBrokerError, type SshCredentialBrokerPort } from '../ssh-credential-broker';

/**
 * SOMENTE PARA TESTES do coletor (parsing, escopo, cadencia): entrega a senha sintetica do duble de host sem
 * grant/aprovacao. NUNCA importar em codigo de producao; as garantias reais do broker sao testadas em
 * `ssh-credential-broker.test.ts` e `ssh-credential-broker.integration.test.ts`.
 */
export function testBroker(hosts: {
  getDecryptedSshCredentials: (hostId: string) => Promise<{ password?: string } | null>;
}): SshCredentialBrokerPort {
  return {
    async preflight() {},
    async withCredential(request, use) {
      const credentials = await hosts.getDecryptedSshCredentials(request.hostId);
      if (!credentials?.password) throw new SshCredentialBrokerError('CREDENTIAL_UNAVAILABLE');
      return use({ password: credentials.password });
    },
  };
}
