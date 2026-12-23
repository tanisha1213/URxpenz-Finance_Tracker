import API from './api'
import { fetchWithOfflineCache } from './offlineSyncService'

export const getDashboardSummary = () =>
  fetchWithOfflineCache({
    cacheKey: 'xpenz_cached_summary',
    apiCall: () => API.get('/dashboard/summary'),
    defaultValue: null
  })
