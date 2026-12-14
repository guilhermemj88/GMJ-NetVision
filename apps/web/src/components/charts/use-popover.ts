'use client';

import { useEffect, useRef, useState, type RefObject } from 'react';

/** Fecha um popover ao clicar fora ou com Esc (nos dois casos é um «cancelar»). */
export function useDismiss(ref: RefObject<HTMLElement | null>, open: boolean, onDismiss: () => void) {
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  useEffect(() => {
    if (!open) return;
    const pointer = (event: Event) => {
      if (ref.current && !ref.current.contains(event.target as Node)) dismiss.current();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        dismiss.current();
      }
    };
    document.addEventListener('mousedown', pointer);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', pointer);
      document.removeEventListener('keydown', key);
    };
  }, [ref, open]);
}

/** O elemento está perto da área visível? Sem `IntersectionObserver`, considera que sim. */
export function useInView(ref: RefObject<Element | null>): boolean {
  const [visible, setVisible] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver((entries) => setVisible(entries.some((entry) => entry.isIntersecting)), { rootMargin: '300px 0px' });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return visible;
}
