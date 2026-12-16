import type { ClientsCatalog } from '../clients-catalog';
import { IMPLANTAR_CLIENTS_CATALOG } from './implantar';

/** Catálogos declarativos por operadora; novas operadoras entram aqui sem alterar o motor de renderização. */
export const CLIENTS_CATALOGS: Readonly<Record<string, ClientsCatalog>> = {
  IMPLANTAR: IMPLANTAR_CLIENTS_CATALOG,
};
