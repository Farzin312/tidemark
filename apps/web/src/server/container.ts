/**
 * Process-wide singleton of the @cadence/app container (survives Next.js dev HMR via globalThis).
 * Server-only: route handlers import this; client components never do.
 */
import { CadenceApi, createAppContainer, type AppContainer } from '@cadence/app';

interface CadenceGlobal {
  __cadence?: { container: AppContainer; api: CadenceApi };
}

const g = globalThis as typeof globalThis & CadenceGlobal;

function instance(): { container: AppContainer; api: CadenceApi } {
  if (!g.__cadence) {
    const container = createAppContainer();
    g.__cadence = { container, api: new CadenceApi(container) };
  }
  return g.__cadence;
}

export function getContainer(): AppContainer {
  return instance().container;
}

export function getApi(): CadenceApi {
  return instance().api;
}
