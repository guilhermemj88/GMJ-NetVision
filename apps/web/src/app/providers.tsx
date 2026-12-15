'use client';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { usePathname, useRouter } from 'next/navigation';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { getMe, login as loginRequest, logout as logoutRequest } from '@/lib/api';
import { isMapVisualLabEnabled } from '@/lib/map-visual-lab';
import { isVsiDiagnosticPreviewEnabled } from '@/lib/vsi-diagnostic-preview';
import type { AuthUser, LoginInput } from '@gmj/shared';

interface AuthState {
  user: AuthUser | null;
  loading: boolean;
  signIn: (input: LoginInput) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthState>({
  user: null,
  loading: true,
  signIn: async () => undefined,
  logout: async () => undefined,
});

export function useAuth(): AuthState {
  return useContext(AuthContext);
}

/**
 * Rotas sem sessão: login, links públicos de mapa/NOC e a pagina interna de
 * snapshot (protegida por token ASSINADO e curto, aberta só pelo renderer).
 *
 * O laboratório MAP-VISUAL-V2 (`/map-visual-preview`) também é sem sessão, mas
 * SOMENTE quando habilitado em ambiente local/isolado (next dev ou build de
 * preview). Em produção a rota responde 404 e segue o fluxo privado normal.
 */
export function isPublicPath(pathname: string): boolean {
  return (
    pathname === '/login' ||
    pathname.startsWith('/view/') ||
    pathname.startsWith('/snapshot/') ||
    (isMapVisualLabEnabled() && pathname.startsWith('/map-visual-preview')) ||
    // Preview do Diagnostico VSI/VPLS: so fixtures, so em dev/preview (em producao a pagina e 404).
    (isVsiDiagnosticPreviewEnabled() && pathname.startsWith('/vsi-diagnostic-preview'))
  );
}

export function Providers({ children }: { children: ReactNode }) {
  const [client] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { staleTime: 15_000, refetchOnWindowFocus: false, retry: 1 },
          mutations: { retry: 0 },
        },
      }),
  );
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState(true);
  const [checkedPath, setCheckedPath] = useState<string | null>(null);
  const pathname = usePathname();
  const router = useRouter();

  // Isolamento do cache de gráficos por contexto autorizado: ao sair, entrar com outro utilizador ou mudar o papel,
  // as consultas de gráficos (dados, variáveis, catálogo) são descartadas — nunca passam de uma sessão para outra.
  const authScope = user ? `${user.id}:${user.role}` : null;
  const previousAuthScope = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (previousAuthScope.current !== undefined && previousAuthScope.current !== authScope) {
      client.removeQueries({ queryKey: ['charts'] });
    }
    previousAuthScope.current = authScope;
  }, [authScope, client]);

  useEffect(() => {
    if (isPublicPath(pathname)) {
      setUser(null);
      setLoading(false);
      setCheckedPath(pathname);
      return;
    }

    let cancelled = false;
    setLoading(true);
    getMe()
      .then((response) => {
        if (cancelled) return;
        setUser(response.user);
        setCheckedPath(pathname);
      })
      .catch(() => {
        if (cancelled) return;
        setUser(null);
        setCheckedPath(pathname);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [pathname]);

  useEffect(() => {
    if (!loading && checkedPath === pathname && !user && !isPublicPath(pathname)) {
      router.replace('/login');
    }
  }, [loading, checkedPath, user, pathname, router]);

  const signIn = useCallback(async (input: LoginInput) => {
    const response = await loginRequest(input);
    setUser(response.user);
    setCheckedPath('/');
    setLoading(false);
  }, []);

  const logout = useCallback(async () => {
    await logoutRequest().catch(() => undefined);
    setUser(null);
    setLoading(false);
    setCheckedPath('/login');
    router.replace('/login');
  }, [router]);

  if (loading && !isPublicPath(pathname)) {
    return (
      <div className="auth-loading">
        <span className="map-loading__radar" />
        <strong>Verificando sessão</strong>
      </div>
    );
  }

  return (
    <QueryClientProvider client={client}>
      <AuthContext.Provider value={{ user, loading, signIn, logout }}>
        {children}
      </AuthContext.Provider>
    </QueryClientProvider>
  );
}
