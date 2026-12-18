-- Privilegios minimos de leitura para o Fast Observer no banco operacional.
-- Aplicar como owner/superuser no banco operacional, substituindo o papel de leitura
-- do observer (ex.: netvision_fast_observer). A role deve continuar sem escrita e com
-- read-only transacional; o espelho so executa SELECT.
--
-- Sem SELECT em "MitigationTrafficObservation" o ApiObservationMirrorReader cai em
-- SOURCE_UNAVAILABLE e o observer volta a duplicar GETs SNMP com o Fast polling da API.
-- O grant e reversivel: REVOKE SELECT ON TABLE "MitigationTrafficObservation" FROM <ROLE>;

GRANT SELECT ON TABLE
  "Device",
  "Interface",
  "SnmpCredential",
  "BgpMitigationProfile",
  "MitigationTrafficObservation"
TO <OBSERVER_READONLY_ROLE>;
