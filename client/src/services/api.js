import axios from 'axios'

export const PROD_API_URL = 'https://urxpenz-finance-tracker.vercel.app/api'
const NETWORK_OFFLINE_COOLDOWN_MS = 12000

const isNativePlatform = () =>
  typeof window !== 'undefined' && (
    !!window.Capacitor ||
    window.location.protocol === 'capacitor:' ||
    window.location.protocol === 'file:' ||
    (window.location.hostname === 'localhost' && window.location.port !== '5173' && window.location.port !== '4173')
  )

const getBaseURL = () => {
  if (import.meta.env.VITE_API_URL) {
    return import.meta.env.VITE_API_URL
  }

  if (isNativePlatform()) {
    return PROD_API_URL
  }

  // In any browser environment (whether hosted on Vercel or running locally), use relative '/api'
  if (typeof window !== 'undefined' && window.location && window.location.origin) {
    return '/api'
  }

  return PROD_API_URL
}

export const markNetworkOffline = () => {
  if (typeof window !== 'undefined') {
    window.__xpenzLastNetFailAt = Date.now()
  }
}

export const markNetworkOnline = () => {
  if (typeof window !== 'undefined') {
    window.__xpenzLastNetFailAt = 0
  }
}

export const isLikelyOnline = () => {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return false
  }
  if (typeof window !== 'undefined' && window.__xpenzLastNetFailAt) {
    if (Date.now() - window.__xpenzLastNetFailAt < NETWORK_OFFLINE_COOLDOWN_MS) {
      return false
    }
  }
  return true
}

const API = axios.create({
  baseURL: getBaseURL(),
  timeout: 4500
})

API.interceptors.request.use((config) => {
  const token = localStorage.getItem('token')
  if (token) {
    config.headers.Authorization = `Bearer ${token}`
  }

  // Give cold-start/external-API routes generous timeouts while keeping 4.5s for offline-first CRUD
  const reqUrl = config.url || ''
  if (!config.timeout || config.timeout === 4500) {
    if (reqUrl.includes('/billing') || reqUrl.includes('/ai')) {
      config.timeout = 25000
    } else if (reqUrl.includes('/auth') || reqUrl.includes('/referral') || reqUrl.includes('/reports')) {
      config.timeout = 15000
    }
  }

  return config
})

API.interceptors.response.use(
  (response) => {
    markNetworkOnline()
    return response
  },
  async (error) => {
    const originalRequest = error.config

    // Track network/timeout failures so subsequent calls skip hanging and use offline mode immediately
    if (!error.response || error.code === 'ECONNABORTED' || error.code === 'ERR_NETWORK') {
      markNetworkOffline()
    }

    // Failover ONLY for local browser Vite dev server (5173/4173), NEVER for Capacitor Android localhost
    const isLocalViteDev =
      typeof window !== 'undefined' &&
      !isNativePlatform() &&
      (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') &&
      (window.location.port === '5173' || window.location.port === '4173')

    if (
      isLocalViteDev &&
      originalRequest &&
      !originalRequest._retry &&
      (!error.response || error.response.status >= 502) &&
      !originalRequest.url?.startsWith('http')
    ) {
      originalRequest._retry = true
      originalRequest.baseURL = PROD_API_URL
      try {
        return await axios(originalRequest)
      } catch (retryErr) {
        return Promise.reject(retryErr)
      }
    }

    if (error.response?.status === 401 && !error.response?.data?.isGatewayError) {
      localStorage.removeItem('token')
      localStorage.removeItem('user')
      const path = window.location.pathname
      if (path !== '/login' && path !== '/signup' && path !== '/forgot-password' && !path.startsWith('/reset-password')) {
        window.location.href = '/login'
      }
    }

    return Promise.reject(error)
  }
)

export default API
