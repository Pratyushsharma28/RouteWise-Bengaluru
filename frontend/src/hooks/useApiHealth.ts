import { useCallback, useEffect, useState } from 'react';
import {
  routeWiseApi,
  type BackendEnvelope,
  type HealthData,
} from '../services/routeWiseApi';

export interface ApiHealthState {
  loading: boolean;
  error: string | null;
  response: BackendEnvelope<HealthData> | null;
  refresh: () => void;
}

export function useApiHealth(autoFetch = true): ApiHealthState {
  const [loading, setLoading] = useState(autoFetch);
  const [error, setError] = useState<string | null>(null);
  const [response, setResponse] = useState<BackendEnvelope<HealthData> | null>(
    null,
  );

  const fetchHealth = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await routeWiseApi.getHealth();
      setResponse(data);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Unable to reach the RouteWise backend API.',
      );
      setResponse(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (autoFetch) {
      void fetchHealth();
    }
  }, [autoFetch, fetchHealth]);

  return { loading, error, response, refresh: () => void fetchHealth() };
}
